// Package ldap signs people in against an LDAP directory - OpenLDAP, Active
// Directory, FreeIPA, anything that speaks LDAPv3: the person is found with
// the service account, and their password is checked by binding as them,
// on a connection of its own that is closed after.
//
// What it holds to:
//
//   - the connection is encrypted: ldaps://, or ldap:// with StartTLS.
//     Plain ldap:// is refused unless Config.Insecure says otherwise, for a
//     lab, since the password crosses the network as it was typed
//   - the name typed is escaped as RFC 4515 says before it goes into a
//     filter: a name with *, ( or \ in it finds nobody else
//   - an empty password is refused here, before the directory sees it: an
//     LDAP server takes a bind with a name and no password as anonymous,
//     and says yes (RFC 4513 5.1.2)
//   - a search that finds two people for one name signs in neither
//   - a name nobody has takes as long as a wrong password
//   - a referral to another server is not followed
//   - a sign-in has a time limit, and MaxConns at most run at once: a slow
//     directory slows its sign-ins, not the server
//
// The package knows nothing of accounts: it says who the directory vouched
// for, and the app decides what that opens - usually borgo.SetSession, in the
// handler of a form of its own. Nothing here counts wrong passwords: put
// borgo.Limit on that route.
package ldap

import (
	"context"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"fmt"
	"net"
	"net/url"
	"os"
	"strings"
	"time"
	"unicode"

	goldap "github.com/go-ldap/ldap/v3"
)

// ErrInvalid is a name or password that signs nobody in: no such person,
// two of them, a wrong password, an account the directory has disabled.
var ErrInvalid = errors.New("ldap: wrong name or password")

// ErrUnavailable is the directory not answering, or answering an error.
var ErrUnavailable = errors.New("ldap: the directory could not be reached")

// Config is what the operator decides.
type Config struct {
	// ldaps://host, or ldap://host with StartTLS; port 636 and 389 unless
	// it names another
	URL      string
	StartTLS bool
	// plain ldap:// with no TLS at all: a lab only
	Insecure bool
	// a PEM file of the CA that signed the directory's certificate, for a
	// directory whose certificate is not signed by one the system trusts
	CAFile string
	// the service account the search is made with; empty for an anonymous search
	BindDN, BindPassword string
	// where people are searched for, and how: {username} is the name typed,
	// escaped. "(uid={username})", "(sAMAccountName={username})"
	UserBase, UserFilter string
	// the attributes read: the name, the address, the name shown, and what
	// stays the same when the person is renamed - "" reads entryUUID,
	// objectGUID, ipaUniqueID or nsUniqueId, whichever the directory has
	UsernameAttr, EmailAttr, NameAttr, IDAttr string
	// the attribute of the person that lists their groups as DNs: "memberOf",
	// or "" for none
	GroupAttr string
	// a search for the groups instead, or as well: under GroupBase, by
	// GroupFilter, where {dn} is the person's DN and {username} the name,
	// both escaped. "(member={dn})", "(memberUid={username})"
	GroupBase, GroupFilter string
	// Active Directory: groups within groups count, by
	// LDAP_MATCHING_RULE_IN_CHAIN. Takes the place of GroupFilter
	Nested bool
	// how Person.Groups names a group: "cn" (its common name) or "dn". Two
	// groups in two places can share a common name: where people may make
	// groups of their own, "dn" is the one that says which
	GroupName string
	// the time one exchange may take; 0 is 10 seconds
	Timeout time.Duration
	// sign-ins at work at once, at most, the others waiting; 0 is 4. Each
	// uses two connections: the service account's and the person's
	MaxConns int
}

// Person is who the directory vouched for.
type Person struct {
	DN string
	// what the account is kept under: IDAttr's value after its name and a
	// colon, or "dn:" and the DN where the directory has none
	ID       string
	Username string
	Email    string
	Name     string
	// the groups, and whether the directory was asked about them at all
	Groups      []string
	GroupsKnown bool
}

// Directory is one directory, as this side talks to it.
type Directory struct {
	cfg  Config
	addr *url.URL
	tls  *tls.Config
	// the places for connections, and the service connections kept for
	// the next search
	slots chan struct{}
	idle  chan *conn
}

// conn is a connection, with the time limit of the sign-in it is used by on
// everything it reads and writes: the TLS handshake StartTLS begins has none
// of its own in go-ldap
type conn struct {
	*goldap.Conn
	raw  net.Conn
	used time.Time
}

const (
	maxUsername = 256
	maxPassword = 1024
	maxGroups   = 1000
	// a connection unused for longer may be one a firewall forgot, which
	// takes a whole time limit to find out
	maxIdle = time.Minute
)

// New checks a configuration. It opens no connection: the directory may be
// down at boot, and is asked when somebody signs in.
func New(cfg Config) (*Directory, error) {
	u, err := url.Parse(cfg.URL)
	if err != nil || u.Hostname() == "" {
		return nil, fmt.Errorf("ldap: Config.URL: expected ldaps://host or ldap://host, got %q", cfg.URL)
	}
	switch u.Scheme {
	case "ldaps":
		if cfg.StartTLS {
			return nil, errors.New("ldap: StartTLS is for ldap://: ldaps:// is TLS from the first byte")
		}
	case "ldap":
		if !cfg.StartTLS && !cfg.Insecure {
			return nil, errors.New("ldap: Config.URL is plain ldap:// and Config.StartTLS is off: the password would cross the network as it was typed. Use ldaps://, or StartTLS; Config.Insecure is for a lab only")
		}
	default:
		return nil, fmt.Errorf("ldap: Config.URL: expected ldaps:// or ldap://, got %q", u.Scheme)
	}
	if cfg.BindDN != "" && cfg.BindPassword == "" {
		return nil, errors.New("ldap: Config.BindDN has no BindPassword: a directory takes that bind as anonymous, and says yes")
	}
	if cfg.UserBase == "" {
		return nil, errors.New("ldap: Config.UserBase is needed: where people are searched for")
	}
	if cfg.UserFilter == "" {
		cfg.UserFilter = "(uid={username})"
	}
	if !strings.Contains(cfg.UserFilter, "{username}") {
		return nil, errors.New("ldap: Config.UserFilter must name {username}")
	}
	if _, err := goldap.CompileFilter(strings.ReplaceAll(cfg.UserFilter, "{username}", "x")); err != nil {
		return nil, fmt.Errorf("ldap: Config.UserFilter: %v", err)
	}
	if cfg.GroupFilter != "" || cfg.Nested {
		if cfg.GroupBase == "" {
			return nil, errors.New("ldap: a group search needs Config.GroupBase")
		}
		probe := strings.NewReplacer("{dn}", "x", "{username}", "x").Replace(cfg.GroupFilter)
		if cfg.GroupFilter != "" {
			if probe == cfg.GroupFilter {
				return nil, errors.New("ldap: Config.GroupFilter must name {dn} or {username}: without, everybody is in every group it finds")
			}
			if _, err := goldap.CompileFilter(probe); err != nil {
				return nil, fmt.Errorf("ldap: Config.GroupFilter: %v", err)
			}
		}
	}
	if cfg.UsernameAttr == "" {
		cfg.UsernameAttr = "uid"
	}
	if cfg.EmailAttr == "" {
		cfg.EmailAttr = "mail"
	}
	if cfg.NameAttr == "" {
		cfg.NameAttr = "cn"
	}
	switch cfg.GroupName {
	case "":
		cfg.GroupName = "cn"
	case "cn", "dn":
	default:
		return nil, fmt.Errorf(`ldap: Config.GroupName: expected "cn" or "dn", got %q`, cfg.GroupName)
	}
	if cfg.Timeout <= 0 {
		cfg.Timeout = 10 * time.Second
	}
	if cfg.MaxConns <= 0 {
		cfg.MaxConns = 4
	}
	tc := &tls.Config{MinVersion: tls.VersionTLS12, ServerName: u.Hostname()}
	if cfg.CAFile != "" {
		pem, err := os.ReadFile(cfg.CAFile)
		if err != nil {
			return nil, fmt.Errorf("ldap: Config.CAFile: %v", err)
		}
		pool := x509.NewCertPool()
		if !pool.AppendCertsFromPEM(pem) {
			return nil, errors.New("ldap: Config.CAFile holds no PEM certificate")
		}
		tc.RootCAs = pool
	}
	return &Directory{
		cfg: cfg, addr: u, tls: tc,
		slots: make(chan struct{}, cfg.MaxConns),
		idle:  make(chan *conn, cfg.MaxConns),
	}, nil
}

// dial opens an encrypted connection, as the configuration says. All it ever
// does ends when ctx's time does
func (d *Directory) dial(ctx context.Context) (*conn, error) {
	port := d.addr.Port()
	if port == "" {
		port = map[string]string{"ldaps": goldap.DefaultLdapsPort, "ldap": goldap.DefaultLdapPort}[d.addr.Scheme]
	}
	raw, err := (&net.Dialer{Timeout: d.cfg.Timeout}).DialContext(ctx, "tcp", net.JoinHostPort(d.addr.Hostname(), port))
	if err != nil {
		return nil, err
	}
	deadline, _ := ctx.Deadline()
	raw.SetDeadline(deadline)
	secure := d.addr.Scheme == "ldaps"
	over := raw
	if secure {
		t := tls.Client(raw, d.tls)
		if err := t.HandshakeContext(ctx); err != nil {
			raw.Close()
			return nil, err
		}
		over = t
	}
	c := &conn{Conn: goldap.NewConn(over, secure), raw: raw}
	c.SetTimeout(d.cfg.Timeout)
	c.Start()
	if d.cfg.StartTLS {
		if err := c.StartTLS(d.tls); err != nil {
			raw.Close() // first: go-ldap's own Close waits for its reader
			c.Close()
			return nil, err
		}
	}
	return c, nil
}

// take waits for a place among the connections, for as long as ctx lets it
func (d *Directory) take(ctx context.Context) error {
	select {
	case d.slots <- struct{}{}:
		return nil
	case <-ctx.Done():
		return fmt.Errorf("%w: %v", ErrUnavailable, ctx.Err())
	}
}

func (d *Directory) give() { <-d.slots }

// service is a connection bound as the service account: one kept from
// before, or a new one. The caller holds a place.
func (d *Directory) service(ctx context.Context) (*conn, error) {
	for kept := true; kept; {
		select {
		case c := <-d.idle:
			if !c.IsClosing() && time.Since(c.used) < maxIdle {
				deadline, _ := ctx.Deadline()
				c.raw.SetDeadline(deadline)
				return c, nil
			}
			c.Close()
		default:
			kept = false
		}
	}
	c, err := d.dial(ctx)
	if err != nil {
		return nil, err
	}
	if d.cfg.BindDN != "" {
		err = c.Bind(d.cfg.BindDN, d.cfg.BindPassword)
	} else {
		err = c.UnauthenticatedBind("")
	}
	if err != nil {
		c.Close()
		return nil, err
	}
	return c, nil
}

// keep puts a service connection back for the next search, or closes it
func (d *Directory) keep(c *conn, healthy bool) {
	if !healthy {
		c.Close()
		return
	}
	c.raw.SetDeadline(time.Time{})
	c.used = time.Now()
	select {
	case d.idle <- c:
	default:
		c.Close()
	}
}

// Close closes the connections kept.
func (d *Directory) Close() {
	for {
		select {
		case c := <-d.idle:
			c.Close()
		default:
			return
		}
	}
}

// filter is a filter with the values put in its places, each escaped as
// RFC 4515 says
func filter(template string, values map[string]string) string {
	pairs := make([]string, 0, 2*len(values))
	for k, v := range values {
		pairs = append(pairs, "{"+k+"}", goldap.EscapeFilter(v))
	}
	return strings.NewReplacer(pairs...).Replace(template)
}

// a name somebody may type: no control characters, not too long
func plausible(username string) bool {
	return username != "" && len(username) <= maxUsername && !strings.ContainsFunc(username, unicode.IsControl)
}

// Authenticate finds the person by the name they typed and checks their
// password by binding as them.
func (d *Directory) Authenticate(ctx context.Context, username, password string) (Person, error) {
	username = strings.TrimSpace(username)
	if !plausible(username) || password == "" || len(password) > maxPassword {
		return Person{}, ErrInvalid
	}
	ctx, cancel := context.WithTimeout(ctx, 3*d.cfg.Timeout)
	defer cancel()
	if err := d.take(ctx); err != nil {
		return Person{}, err
	}
	defer d.give()
	svc, err := d.service(ctx)
	if err != nil {
		if goldap.IsErrorWithCode(err, goldap.LDAPResultInvalidCredentials) {
			return Person{}, fmt.Errorf("%w: the service account was refused: check Config.BindDN and BindPassword", ErrUnavailable)
		}
		return Person{}, fmt.Errorf("%w: %v", ErrUnavailable, err)
	}
	p, err := d.find(svc, filter(d.cfg.UserFilter, map[string]string{"username": username}), username)
	if err != nil {
		d.keep(svc, errors.Is(err, ErrInvalid))
		if errors.Is(err, ErrInvalid) {
			d.pretend(ctx)
		}
		return Person{}, err
	}
	// the password, on a connection of its own: the kept one stays the
	// service account's
	user, err := d.dial(ctx)
	if err != nil {
		d.keep(svc, true)
		return Person{}, fmt.Errorf("%w: %v", ErrUnavailable, err)
	}
	err = user.Bind(p.DN, password)
	user.Close()
	if err != nil {
		d.keep(svc, true)
		if goldap.IsErrorWithCode(err, goldap.LDAPResultInvalidCredentials) {
			return Person{}, ErrInvalid
		}
		return Person{}, fmt.Errorf("%w: %v", ErrUnavailable, err)
	}
	err = d.groups(svc, &p, username)
	d.keep(svc, err == nil)
	if err != nil {
		return Person{}, err
	}
	return p, nil
}

// pretend does for a name nobody has what a wrong password costs, so that
// the time an answer takes does not say which names exist. The password typed
// is not sent: it may be somebody's, typed beside a misspelt name
func (d *Directory) pretend(ctx context.Context) {
	c, err := d.dial(ctx)
	if err != nil {
		return
	}
	_ = c.Bind("cn="+rand.Text()+","+d.cfg.UserBase, rand.Text())
	c.Close()
}

// the attributes an ID may be read from, where the operator named none
var idAttrs = []string{"entryUUID", "objectGUID", "ipaUniqueID", "nsUniqueId"}

func (d *Directory) attributes() []string {
	out := []string{d.cfg.UsernameAttr, d.cfg.EmailAttr, d.cfg.NameAttr, "userAccountControl"}
	if d.cfg.IDAttr != "" {
		out = append(out, d.cfg.IDAttr)
	} else {
		out = append(out, idAttrs...)
	}
	if d.cfg.GroupAttr != "" {
		out = append(out, d.cfg.GroupAttr)
	}
	return out
}

// find searches for exactly one person
func (d *Directory) find(c *conn, query, typed string) (Person, error) {
	res, err := c.Search(goldap.NewSearchRequest(d.cfg.UserBase, goldap.ScopeWholeSubtree, goldap.NeverDerefAliases,
		2, int(d.cfg.Timeout/time.Second), false, query, d.attributes(), nil))
	if err != nil && !goldap.IsErrorWithCode(err, goldap.LDAPResultSizeLimitExceeded) {
		if goldap.IsErrorWithCode(err, goldap.LDAPResultNoSuchObject) {
			return Person{}, fmt.Errorf("%w: Config.UserBase names nothing in the directory", ErrUnavailable)
		}
		return Person{}, fmt.Errorf("%w: %v", ErrUnavailable, err)
	}
	// one, and no more behind it: a directory that caps its answers at one
	// says "there are more" beside the first of two. And one with a name: a
	// bind without is anonymous, and says yes to any password
	if err != nil || len(res.Entries) != 1 || res.Entries[0].DN == "" {
		return Person{}, ErrInvalid
	}
	e := res.Entries[0]
	// Active Directory: an account disabled there signs nobody in, whatever
	// its password (ACCOUNTDISABLE, 0x2)
	if uac := e.GetAttributeValue("userAccountControl"); uac != "" {
		var flags int64
		if _, err := fmt.Sscan(uac, &flags); err == nil && flags&2 != 0 {
			return Person{}, ErrInvalid
		}
	}
	p := Person{
		DN:       e.DN,
		Username: strings.TrimSpace(e.GetAttributeValue(d.cfg.UsernameAttr)),
		Email:    strings.ToLower(strings.TrimSpace(e.GetAttributeValue(d.cfg.EmailAttr))),
		Name:     strings.TrimSpace(e.GetAttributeValue(d.cfg.NameAttr)),
	}
	if p.Username == "" {
		p.Username = typed
	}
	p.ID = idOf(e, d.cfg.IDAttr)
	if p.ID == "" {
		// a directory that keeps no ID: the DN, which changes when the
		// person is moved or renamed
		p.ID = "dn:" + strings.ToLower(e.DN)
	}
	if d.cfg.GroupAttr != "" {
		p.GroupsKnown = true
		for _, g := range e.GetAttributeValues(d.cfg.GroupAttr) {
			p.Groups = d.addGroup(p.Groups, g, "")
		}
	}
	return p, nil
}

// idOf reads the ID: objectGUID is sixteen bytes, written as a UUID the way
// Active Directory writes it
func idOf(e *goldap.Entry, named string) string {
	names := idAttrs
	if named != "" {
		names = []string{named}
	}
	for _, n := range names {
		if strings.EqualFold(n, "objectGUID") {
			if raw := e.GetRawAttributeValue(n); len(raw) == 16 {
				return fmt.Sprintf("objectguid:%08x-%04x-%04x-%x-%x",
					uint32(raw[3])<<24|uint32(raw[2])<<16|uint32(raw[1])<<8|uint32(raw[0]),
					uint16(raw[5])<<8|uint16(raw[4]), uint16(raw[7])<<8|uint16(raw[6]), raw[8:10], raw[10:16])
			}
			continue
		}
		if v := strings.TrimSpace(e.GetAttributeValue(n)); v != "" {
			return strings.ToLower(n) + ":" + v
		}
	}
	return ""
}

// addGroup names a group by its DN, or by its common name; name is the
// common name where a search read it
func (d *Directory) addGroup(groups []string, dn, name string) []string {
	if len(groups) >= maxGroups {
		return groups
	}
	g := strings.TrimSpace(dn)
	if d.cfg.GroupName == "cn" {
		g = strings.TrimSpace(name)
		if g == "" {
			parsed, err := goldap.ParseDN(dn)
			if err != nil || len(parsed.RDNs) == 0 || len(parsed.RDNs[0].Attributes) == 0 {
				return groups
			}
			g = parsed.RDNs[0].Attributes[0].Value
		}
	}
	if g == "" || len(g) > 256 || strings.ContainsFunc(g, unicode.IsControl) {
		return groups
	}
	for _, have := range groups {
		if strings.EqualFold(have, g) {
			return groups
		}
	}
	return append(groups, g)
}

// groups adds what a group search finds
func (d *Directory) groups(c *conn, p *Person, username string) error {
	query := d.cfg.GroupFilter
	if d.cfg.Nested {
		query = "(member:1.2.840.113556.1.4.1941:={dn})"
	}
	if query == "" {
		return nil
	}
	p.GroupsKnown = true
	res, err := c.Search(goldap.NewSearchRequest(d.cfg.GroupBase, goldap.ScopeWholeSubtree, goldap.NeverDerefAliases,
		maxGroups, int(d.cfg.Timeout/time.Second), false,
		filter(query, map[string]string{"dn": p.DN, "username": username}), []string{"cn"}, nil))
	if err != nil && !goldap.IsErrorWithCode(err, goldap.LDAPResultSizeLimitExceeded) {
		return fmt.Errorf("%w: the group search: %v", ErrUnavailable, err)
	}
	if res != nil {
		for _, e := range res.Entries {
			p.Groups = d.addGroup(p.Groups, e.DN, e.GetAttributeValue("cn"))
		}
	}
	return nil
}

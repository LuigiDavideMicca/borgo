package borgo

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"sync"
	"time"

	"github.com/LuigiDavideMicca/borgo/internal/tenant"
)

// Realtime in an app with tenants: a relay for each, made when one is needed.
// Topics, counts, histories, resume tokens and marks of readers are the
// relay's own, so there is no name to forget to qualify. What bounds the
// machine - sockets, connections of one client, handshakes - is counted for
// the process, across them all.

type tenantRelays struct {
	mu   sync.Mutex
	byID map[string]*tenantRelayHeld
}

type tenantRelayHeld struct {
	relay *wsRelay
	// the handshakes and sockets that are in it: with none, and no history,
	// it is let go of
	users int
}

// tenantRelay is the relay of one tenant inside the process's; nil for one
// that has none, unless create
func (h *wsRelay) tenantRelay(id string, create bool) *wsRelay {
	h.tenants.mu.Lock()
	defer h.tenants.mu.Unlock()
	if held := h.tenants.byID[id]; held != nil {
		return held.relay
	}
	if !create {
		return nil
	}
	return h.makeTenantRelay(id).relay
}

// makeTenantRelay is called with the lock held
func (h *wsRelay) makeTenantRelay(id string) *tenantRelayHeld {
	own := newWSRelay(h.opts)
	// one instance is one instance on the bus, whatever tenant it speaks of
	own.window, own.id, own.of = h.window, h.id, id
	held := &tenantRelayHeld{relay: own}
	if h.tenants.byID == nil {
		h.tenants.byID = map[string]*tenantRelayHeld{}
	}
	h.tenants.byID[id] = held
	return held
}

// enterTenant is the relay a handshake joins, held until the function is called
func (h *wsRelay) enterTenant(id string) (*wsRelay, func()) {
	h.tenants.mu.Lock()
	defer h.tenants.mu.Unlock()
	held := h.tenants.byID[id]
	if held == nil {
		held = h.makeTenantRelay(id)
	}
	held.users++
	return held.relay, sync.OnceFunc(func() {
		h.tenants.mu.Lock()
		defer h.tenants.mu.Unlock()
		if held.users--; held.users > 0 || h.tenants.byID[id] != held {
			return
		}
		held.relay.mu.Lock()
		idle := len(held.relay.members) == 0 && len(held.relay.keeper.kept) == 0 && len(held.relay.keeper.revoked) == 0 &&
			// a hub's words are ended by the marks of this relay as well
			held.relay.keeper.floor <= time.Now().UnixMilli()-resumeTokenLife.Milliseconds()
		held.relay.mu.Unlock()
		if idle {
			delete(h.tenants.byID, id)
		}
	})
}

// everyRelay is this relay and every tenant's: for a revocation across them
func (h *wsRelay) everyRelay() []*wsRelay {
	if !tenant.On() {
		return []*wsRelay{h}
	}
	h.tenants.mu.Lock()
	defer h.tenants.mu.Unlock()
	all := make([]*wsRelay, 0, len(h.tenants.byID)+1)
	all = append(all, h)
	for _, held := range h.tenants.byID {
		all = append(all, held.relay)
	}
	return all
}

// serveTenant sends a handshake to the relay of its tenant; false in an app
// with none, whose relay this is
func (h *wsRelay) serveTenant(w http.ResponseWriter, r *http.Request) bool {
	if h.of != "" || !tenant.On() {
		return false
	}
	t := tenant.From(r.Context())
	if t == nil {
		http.Error(w, "the socket is for no tenant", http.StatusMisdirectedRequest)
		return true
	}
	own, leave := h.enterTenant(t.ID)
	own.serve(w, r, leave)
	return true
}

// relayIn is the relay of ctx and what its topics are called on a bus. The
// relay is nil where nobody of the tenant is connected and nothing is kept
func relayIn(ctx context.Context, call, topic string) (own *wsRelay, base *wsRelay, scope string, err error) {
	base = processRelay.Load()
	if base == nil {
		return nil, nil, "", fmt.Errorf("borgo.%s: no relay in this process: borgo.Serve mounts one at /ws, and a server of your own mounts borgo.Realtime() there", call)
	}
	if !tenant.On() {
		return base, base, "", nil
	}
	t := tenant.From(ctx)
	if t == nil {
		if tenant.IsAcross(ctx) {
			return nil, nil, "", tenant.ErrOne
		}
		return nil, nil, "", tenant.ErrNone
	}
	return base.tenantRelay(t.ID, keepRuleOf(topic) != nil), base, tenant.ScopeOf(t.ID), nil
}

// PushIn is Push to the subscribers of the tenant of ctx: a topic is a
// tenant's own, and "orders" of one is not "orders" of another. In an app
// without tenants it is Push. Work across tenants is refused: name each with
// InTenant.
func PushIn[T any](ctx context.Context, topic, event string, data T) error {
	return PushEachIn(ctx, []string{topic}, event, data)
}

// PushEachIn is PushEach to the subscribers of the tenant of ctx.
func PushEachIn[T any](ctx context.Context, topics []string, event string, data T) error {
	if len(topics) == 0 {
		return nil
	}
	if !tenant.On() {
		if len(topics) == 1 {
			return Push(topics[0], event, data)
		}
		return PushEach(topics, event, data)
	}
	_, base, scope, err := relayIn(ctx, "PushIn", topics[0])
	if err != nil {
		return err
	}
	raw, err := base.encodeForEach(topics, event, data)
	if err != nil {
		return err
	}
	if send := fanOut.Load(); send != nil {
		for _, topic := range topics {
			if err := (*send)(scope+topic, event, raw); err != nil {
				return err
			}
		}
		return nil
	}
	for _, topic := range topics {
		own, _, _, err := relayIn(ctx, "PushIn", topic)
		if err != nil {
			return err
		}
		if own != nil {
			if err := own.publishEvent(topic, event, raw); err != nil {
				return err
			}
		}
	}
	return nil
}

// relayOnBus is the relay an event of the bus is for, and its topic there:
// nil for a tenant nobody of is connected here
func relayOnBus(base *wsRelay, topic string) (*wsRelay, string, error) {
	if !tenant.On() {
		return base, topic, nil
	}
	id, own := tenant.Split(topic)
	if id == "" || id == "*" {
		return nil, "", errors.New("borgo.Deliver: the topic names no tenant: deliver what borgo.FanOut was given, as it was")
	}
	return base.tenantRelay(id, keepRuleOf(own) != nil), own, nil
}

// SubscribersIn is Subscribers of a topic of the tenant of ctx.
func SubscribersIn[T any](ctx context.Context, topic string) ([]T, error) {
	own, _, _, err := relayIn(ctx, "SubscribersIn", topic)
	if err != nil || own == nil {
		return nil, err
	}
	return subscribersOf[T](own, topic), nil
}

// SubscriberCountIn is SubscriberCount of a topic of the tenant of ctx.
func SubscriberCountIn(ctx context.Context, topic string) (int, error) {
	own, _, _, err := relayIn(ctx, "SubscriberCountIn", topic)
	if err != nil || own == nil {
		return 0, err
	}
	return own.holds(topic), nil
}

// DisconnectIn is Disconnect among the sockets of the tenant of ctx, and with
// AcrossTenants among everybody's. The app's match is asked of no other
// tenant's sessions: account 7 of one is not account 7 of another. In an app
// without tenants it is Disconnect.
func DisconnectIn[T any](ctx context.Context, match func(session T, topics []string) bool) (int, error) {
	if !tenant.On() {
		return Disconnect(match), nil
	}
	of, err := revokedIn(ctx)
	if err != nil {
		return 0, err
	}
	n := 0
	for _, own := range processRelay.Load().relaysOf(of) {
		n += own.disconnect(matching(match))
	}
	return n, nil
}

// ForgetForIn is ForgetFor for the readers of the tenant of ctx, and with
// AcrossTenants for everybody's. The 256 calls that are remembered are a
// tenant's own: one that makes more ends its own readers' tokens. In an app
// without tenants it is ForgetFor.
func ForgetForIn[T any](ctx context.Context, match func(session T) bool) (int, error) {
	if !tenant.On() {
		return ForgetFor(match), nil
	}
	of, err := revokedIn(ctx)
	if err != nil {
		return 0, err
	}
	return forgetForOf(of, match), nil
}

// ForgetReadersIn is ForgetReaders for the accounts of the tenant of ctx, and
// with AcrossTenants for those a key names in any. In an app without tenants
// it is ForgetReaders.
func ForgetReadersIn(ctx context.Context, keys ...string) error {
	if !tenant.On() {
		return ForgetReaders(keys...)
	}
	of, err := revokedIn(ctx)
	if err != nil {
		return err
	}
	return forgetReadersOf(of, keys)
}

// everyTenant is a revocation that names them all; "" is an app with none
const everyTenant = "*"

// revokedIn is whose readers a revocation is about: one tenant, or everybody
// when the context says so by name
func revokedIn(ctx context.Context) (string, error) {
	if t := tenant.From(ctx); t != nil {
		return t.ID, nil
	}
	if tenant.IsAcross(ctx) {
		return everyTenant, nil
	}
	return "", tenant.ErrNone
}

// relaysOf are the relays a revocation reaches in this process
func (h *wsRelay) relaysOf(of string) []*wsRelay {
	switch {
	case h == nil:
		return nil
	case of == "":
		return []*wsRelay{h}
	case of == everyTenant:
		return h.everyRelay()
	}
	if own := h.tenantRelay(of, false); own != nil {
		return []*wsRelay{own}
	}
	return nil
}

// ForgetIn is Forget for the streams of the tenant of ctx, and with
// AcrossTenants for everybody's. In an app without tenants it is Forget.
func (h *SSEHub) ForgetIn(ctx context.Context) error {
	if !tenant.On() {
		h.Forget()
		return nil
	}
	of, err := revokedIn(ctx)
	if err != nil {
		return err
	}
	if of != everyTenant {
		h.in(of).Forget()
		return nil
	}
	for _, own := range h.everyHub() {
		own.Forget()
	}
	return nil
}

// ForgetIn is Forget for the topics of the tenant of ctx.
func ForgetIn(ctx context.Context, topics ...string) error {
	if !tenant.On() {
		return Forget(topics...)
	}
	_, base, _, err := relayIn(ctx, "ForgetIn", "")
	if err != nil || len(topics) == 0 {
		return err
	}
	// made when there is none: what the other instances are told goes through it
	return base.tenantRelay(tenant.From(ctx).ID, true).forgetTopics(topics)
}

// unnamedTenant logs a call that names no tenant and has no error to return
func unnamedTenant(call, instead string) bool {
	err := noTenantNamed(call, instead)
	if err != nil {
		log.Print(err)
	}
	return err != nil
}

// --- event streams ---------------------------------------------------------------

// in is the hub of one tenant inside this one, made when it is asked for
func (h *SSEHub) in(id string) *SSEHub {
	h.mu.Lock()
	defer h.mu.Unlock()
	if own := h.tenants[id]; own != nil {
		return own
	}
	h.began = true
	own := NewSSEHub()
	own.of = id
	if h.kept != nil {
		own.kept = &hubHistory{opts: h.kept.opts, epoch: newEpoch(), streams: map[chan struct{}]struct{}{}}
	}
	if h.shut {
		own.shut = true
		close(own.closedChan())
		return own
	}
	if h.tenants == nil {
		h.tenants = map[string]*SSEHub{}
	}
	h.tenants[id] = own
	return own
}

// PublishIn is Publish to the clients of the tenant of ctx, and with
// AcrossTenants to everybody's. In an app without tenants it is Publish.
func (h *SSEHub) PublishIn(ctx context.Context, event string, data any) error {
	if !tenant.On() {
		h.Publish(event, data)
		return nil
	}
	if _, err := json.Marshal(data); err != nil {
		return err
	}
	if t := tenant.From(ctx); t != nil {
		h.in(t.ID).Publish(event, data)
		return nil
	}
	if !tenant.IsAcross(ctx) {
		return tenant.ErrNone
	}
	for _, own := range h.everyHub() {
		own.Publish(event, data)
	}
	return nil
}

// SubscribersIn is Subscribers of the tenant of ctx.
func (h *SSEHub) SubscribersIn(ctx context.Context) (int, error) {
	if !tenant.On() {
		return h.Subscribers(), nil
	}
	if t := tenant.From(ctx); t != nil {
		return h.in(t.ID).Subscribers(), nil
	}
	if !tenant.IsAcross(ctx) {
		return 0, tenant.ErrNone
	}
	n := 0
	for _, own := range h.everyHub() {
		n += own.Subscribers()
	}
	return n, nil
}

func (h *SSEHub) everyHub() []*SSEHub {
	h.mu.Lock()
	defer h.mu.Unlock()
	all := make([]*SSEHub, 0, len(h.tenants))
	for _, own := range h.tenants {
		all = append(all, own)
	}
	return all
}

// forTenant is the hub a stream is served from; false when it was answered
func (h *SSEHub) forTenant(w http.ResponseWriter, r *http.Request) (*SSEHub, bool) {
	if h.of != "" || !tenant.On() {
		return h, true
	}
	t := tenant.From(r.Context())
	if t == nil {
		http.Error(w, "the stream is for no tenant", http.StatusMisdirectedRequest)
		return nil, false
	}
	return h.in(t.ID), true
}

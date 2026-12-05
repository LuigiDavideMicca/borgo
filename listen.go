package borgo

import (
	"fmt"
	"net"
	"os"
)

// listenAddr is where the public port listens. Every interface unless
// BORGO_HOST names one: an app behind a proxy on the same machine sets
// 127.0.0.1 and is then reachable through the proxy and no other way,
// whatever the firewall says. The value is an IP address, as net.Listen
// takes it; a name would be resolved at start and listen on whichever of
// its addresses came first, so it is refused.
func listenAddr(port string) (string, error) {
	host := os.Getenv("BORGO_HOST")
	if host == "" {
		return ":" + port, nil
	}
	if net.ParseIP(host) == nil {
		return "", fmt.Errorf("borgo: BORGO_HOST=%q is not an IP address (127.0.0.1 for this machine only, unset for every interface)", host)
	}
	return net.JoinHostPort(host, port), nil
}

// Two addresses of one server, asked in turns: a round of one, a round of the
// other, the order changed each time, so that what the machine does meanwhile
// falls on both. For bench/ts-route.ts; no scenario of run.ts uses it.
//
//	go run ./bench/tools/pair [-rounds 20] [-for 1s] [-c 1,32] <url> <url>
package main

import (
	"flag"
	"fmt"
	"io"
	"net/http"
	"os"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
)

func round(client *http.Client, url string, clients int, length time.Duration) (perSecond float64, took []time.Duration) {
	var mu sync.Mutex
	var all sync.WaitGroup
	started := time.Now()
	for range clients {
		all.Go(func() {
			var mine []time.Duration
			for time.Since(started) < length {
				asked := time.Now()
				res, err := client.Get(url)
				if err != nil || res.StatusCode != 200 {
					fmt.Fprintln(os.Stderr, url, err, res)
					os.Exit(1)
				}
				io.Copy(io.Discard, res.Body)
				res.Body.Close()
				mine = append(mine, time.Since(asked))
			}
			mu.Lock()
			took = append(took, mine...)
			mu.Unlock()
		})
	}
	all.Wait()
	return float64(len(took)) / time.Since(started).Seconds(), took
}

// a mean and no median: the clock of Windows counts in steps longer than a call
func mean(took []time.Duration) time.Duration {
	var all time.Duration
	for _, one := range took {
		all += one
	}
	return (all / time.Duration(len(took))).Round(time.Microsecond)
}

func main() {
	rounds := flag.Int("rounds", 20, "rounds of each address")
	length := flag.Duration("for", time.Second, "how long a round is")
	connections := flag.String("c", "1,32", "how many ask at once, a table for each")
	flag.Parse()
	urls := flag.Args()
	if len(urls) != 2 {
		flag.Usage()
		os.Exit(2)
	}
	for _, c := range strings.Split(*connections, ",") {
		clients, _ := strconv.Atoi(c)
		client := &http.Client{Transport: &http.Transport{MaxIdleConnsPerHost: clients, DisableCompression: true}}
		for _, url := range urls {
			round(client, url, clients, *length)
		}
		var rates [2][]float64
		var took [2][]time.Duration
		var ratios []float64
		for i := range *rounds {
			for _, which := range []int{i % 2, 1 - i%2} {
				rate, times := round(client, urls[which], clients, *length)
				rates[which] = append(rates[which], rate)
				took[which] = append(took[which], times...)
			}
			ratios = append(ratios, rates[0][i]/rates[1][i])
		}
		slices.Sort(ratios)
		fmt.Printf("%d at once, %d rounds of %s each\n", clients, *rounds, *length)
		for i, url := range urls {
			slices.Sort(rates[i])
			slices.Sort(took[i])
			fmt.Printf("  %-44s %8.0f/s (%.0f to %.0f)   mean %v  p99 %v\n", url, rates[i][len(rates[i])/2], rates[i][0], rates[i][len(rates[i])-1], mean(took[i]), took[i][len(took[i])*99/100].Round(time.Microsecond))
		}
		fmt.Printf("  the first answers %.1f times what the second does, round by round (%.1f to %.1f)\n", ratios[len(ratios)/2], ratios[0], ratios[len(ratios)-1])
	}
}

// load <seconds> <connections> <url>: requests a second and latencies, keep-alive
package main

import (
	"fmt"
	"io"
	"net/http"
	"os"
	"sort"
	"strconv"
	"sync"
	"time"
)

func main() {
	secs, _ := strconv.Atoi(os.Args[1])
	conns, _ := strconv.Atoi(os.Args[2])
	url := os.Args[3]
	c := &http.Client{Transport: &http.Transport{MaxIdleConnsPerHost: conns, DisableCompression: true}}
	end := time.Now().Add(time.Duration(secs) * time.Second)
	var mu sync.Mutex
	var all []float64
	bad := 0
	var wg sync.WaitGroup
	t0 := time.Now()
	for range conns {
		wg.Add(1)
		go func() {
			defer wg.Done()
			var mine []float64
			b := 0
			for time.Now().Before(end) {
				req, _ := http.NewRequest("GET", url, nil)
				req.Header.Set("Accept-Encoding", "gzip")
				t := time.Now()
				res, err := c.Do(req)
				if err != nil {
					b++
					continue
				}
				io.Copy(io.Discard, res.Body)
				res.Body.Close()
				if res.StatusCode != 200 {
					b++
				}
				mine = append(mine, float64(time.Since(t).Microseconds())/1000)
			}
			mu.Lock()
			all = append(all, mine...)
			bad += b
			mu.Unlock()
		}()
	}
	wg.Wait()
	sort.Float64s(all)
	fmt.Printf("%6.0f req/s  p50 %6.1f ms  p99 %6.1f ms  bad %d\n", float64(len(all))/time.Since(t0).Seconds(), all[len(all)/2], all[len(all)*99/100], bad)
}

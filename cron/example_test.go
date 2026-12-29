package cron_test

import (
	"context"
	"fmt"
	"time"

	"github.com/LuigiDavideMicca/borgo/v2/cron"
)

// When a schedule runs next, in the zone it names.
func ExampleParse() {
	spec, err := cron.Parse("CRON_TZ=Europe/Rome 30 2 * * *", nil)
	if err != nil {
		panic(err)
	}
	// the night the clocks jump from 02:00 to 03:00: 02:30 does not exist
	from := time.Date(2026, 3, 28, 12, 0, 0, 0, time.UTC)
	for range 2 {
		from = spec.Next(from)
		fmt.Println(from.In(spec.Location()).Format("2006-01-02 15:04 MST"))
	}
	// Output:
	// 2026-03-29 03:00 CEST
	// 2026-03-30 02:30 CEST
}

// A scheduler in a program that does not run borgo.Serve.
func ExampleScheduler() {
	s := cron.New()
	err := s.Add(cron.Job{
		Name:    "sweep",
		Spec:    "@every 10m",
		Overlap: cron.Queue,
		Run: func(ctx context.Context) error {
			fmt.Println("sweeping for", cron.Scheduled(ctx))
			return nil
		},
	})
	if err != nil {
		panic(err)
	}
	if err := s.Start(context.Background()); err != nil {
		panic(err)
	}
	defer s.Stop(context.Background())
	fmt.Println("started")
	// Output: started
}

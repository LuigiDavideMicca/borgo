# One, two and four render processes

The measurement behind docs/deploy.md, "More than one core for the pages".
`run.sh` builds examples/tasks, starts it with `BORGO_RENDER_PROCESSES` at 1,
2 and 4, and loads two pages with `_load/main.go`: `/`, whose loader asks the
api for the tasks, and `/hydration`, which asks nothing. Both leave
gzipped and `no-store`. It takes the branch as a git bundle, `/in/repo.bundle`,
in an image with bun, go and git, with this directory at `/meas`.

Run on 2026-12-23, a Linux container on Docker Desktop (WSL2), Windows 11,
8 threads shared with the load generator, bun 1.5.0. Two rounds:

| processes | page | req/s | p50 | p99 |
| --- | --- | --- | --- | --- |
| 1 | `/` | 2851, 2696 | 10.6, 11.2 ms | 22.7, 24.9 ms |
| 1 | `/hydration` | 3366, 3536 | 8.4, 8.1 ms | 22.3, 19.2 ms |
| 2 | `/` | 4146, 4205 | 7.0, 6.9 ms | 18.9, 18.3 ms |
| 2 | `/hydration` | 6321, 6301 | 4.4, 4.4 ms | 12.5, 12.9 ms |
| 4 | `/` | 4286, 4359 | 6.6, 6.6 ms | 20.8, 19.4 ms |
| 4 | `/hydration` | 8339, 7885 | 3.3, 3.4 ms | 11.3, 12.6 ms |

No answer failed. Memory at the end of the first round, resident: 108 MB for
`borgo start` and its render service at 1; 89 to 102 MB for each process more;
37 MB for the front.

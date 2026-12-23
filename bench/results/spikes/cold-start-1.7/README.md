# Cold start of the 1.7 image

The measurement behind docs/deploy.md, "Cold start, measured". The method is
that of `cold-start-0.30`, on loopback:

    docker build -f examples/tasks/Dockerfile -t zz-cold .
    bun bench/results/spikes/cold-start-1.7/cold.ts

Run on 2026-12-23, Docker Desktop (WSL2), Windows 11, bun 1.5.0. First `200`
on `/`, in milliseconds from `docker run`:

| round | runs | median |
| --- | --- | --- |
| 1 | 417, 409, 518, 512, 528 | 512 |
| 2 | 503, 537, 512, 490, 430 | 503 |

`/healthz`, asked first, answered in about 400 ms in four runs and about
1,480 in six, where the page had answered long before: its first connection
had met Docker Desktop's port before the container was behind it, and waited
the second TCP takes to try again. It says nothing of the app, so the page is
the number the docs give. Read inside the container, with no port in between,
the render service was ready 0.21 to 0.24 s after the container started, the
same at a first start and at the three after it.

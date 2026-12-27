Page views are collected by the `analytics` package, not by code of this app.
The page that shows them is the package's own; do not add one under `pages/`.
The data is in the table `analytics_views`: read it through `GET /api/analytics/stats`, never with a query of the app's.
`bunx borgo analytics prune` removes the views older than `ANALYTICS_KEEP_DAYS`.

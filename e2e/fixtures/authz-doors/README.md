The Go half of the app for e2e/authz-doors.e2e.ts, and the pages only that
spec asks. The rest of the app - one subtree per way of closing one, the
same things behind each door - is written by the spec from
packages/borgo/test/fixtures/doors-app.ts, which test/authz-doors.test.ts
asks the render service alone. Here it is asked through the Go front, where
api/middleware.go and the page cache are.

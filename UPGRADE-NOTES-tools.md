# Upgrade notes: borgogen, the CLI and the templates

- **A refusal written through a helper leaves the route's type.** `fail(w, http.StatusNotFound, "no such task")`, where `fail` calls `borgo.JSON(w, status, ...)`, no longer adds its body to the route's response, as a constant status in `borgo.JSON` itself never did. The type only gets narrower; the interface is still declared. Code that asserted the refusal on the answer (`data as Refusal`) reads a body the client never returned: catch the `ApiError` instead.
- **The statuses in `.borgo/api-routes.json` are the ones the route answers.** A body written after `w.WriteHeader(403)` is no longer a 200, and borgo's own handlers called from yours are recorded.
- **Generated Dockerfiles leave `sass-embedded` out of the image.** An app scaffolded earlier can take the last lines of the new `RUN mkdir /out` step: 54 MB less.

### Fixed

- Worker preview verification retries a newly published deployment record when Cloudflare returns
  HTTP 404. The four retries add at most 15 seconds of waiting. Denied access or an empty response
  still fails verification immediately (#371).

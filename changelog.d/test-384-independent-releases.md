### Added

- CI now rehearses independent releases for both sites in disposable Git repositories. It checks
  that imported changes stay out of new releases and that retries recover missing releases
  without duplicating tags or notes.

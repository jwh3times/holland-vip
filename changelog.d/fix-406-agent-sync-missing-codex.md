### Fixed

- The agent sync check commits regenerated files back to a pull request again. It had failed on any
  drift since `.codex/` was removed from the repository, because it tried to stage a folder that did
  not exist (#406).

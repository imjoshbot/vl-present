// Where the shared board lives. The site is public; the data repo should be PRIVATE.
// Everyone who edits needs (1) collaborator access to the data repo and (2) a GitHub token.
window.BOARD_CONFIG = {
  owner: "imjoshbot",            // GitHub user or org that owns the data repo
  repo: "vl-present-data",       // private repo holding board.json
  branch: "main",
  path: "board.json",

  // Local preview only (localhost / file): loads this file and saves to the browser instead of GitHub.
  localDataUrl: "../data/board.json"
};

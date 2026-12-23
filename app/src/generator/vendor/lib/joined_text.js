'use strict';
// Lesson3-owned stand-in, NOT an upstream file (see ../PROVENANCE.md). lesson_contract.js requires this
// path inside checkModule(), which Lesson3 never calls, but `next build` resolves every require and
// fails when the file is missing. Upstream's joined_text.js and its word list are not vendored.
module.exports = {
  checkJoined() {
    throw new Error('joined_text.js is not vendored: Lesson3 never runs checkModule()');
  },
};

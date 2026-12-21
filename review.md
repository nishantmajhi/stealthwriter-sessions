# StealthWriter Sessions: review

Reviewed 2026-12-21, starting from the author's copy of 2026-12-20 (`a7c6698`).

A Manifest V3 extension that works StealthWriter's Humanizer page for the user:
it presses Humanize, swaps every red sentence for a green alternative, and does
the same for texts sent by the Magic ReWrite desktop app. It has no build step
and no dependencies. `README.md` explains it.

## What was checked

| Check | How | Result |
|---|---|---|
| The decisions in all three scripts | `npm test`, against stand-ins | 97 tests, all pass |
| The manifest | `tests/manifest.test.js` | Every file it names exists, every permission is used, none is missing |
| The agreement with Magic ReWrite | By hand, once: the app's own `TestExtensionEndToEnd` (`go test -tags e2e`) running the real `extension.go`, with this extension's real files answering against the stand-in page | Passes with one round (Mini, 8) and with two (Pro, 10, with the unchanged check) |
| In a real browser | By hand, once: loaded unpacked in Playwright's Chromium 153 with a throwaway profile, `stealthwriter.ai` mapped to a fixture page on this computer and every other host blocked, the real `extension.go` as the app | A two-round job came back whole, the second tab opened, the notification was shown, the toast was hidden. The popup went from "No text detected" to "All 2 sentences are green" |
| The README | Against the code | Right as far as it went. Added: the popup screens it left out, the format of a job and of a report, how the parts talk to each other, the tests |

**Not checked: the live site.** Nothing here opened stealthwriter.ai. What the
README says about the page's markup is the author's, last verified by them on
2026-12-16, and the stand-in page is built from it. The author's note also says
that the two-round mode has not been tried on the live site yet.

## Bugs fixed

All in `content.js`. Each has a test marked `regression` in `tests/run.test.js`
or `tests/job.test.js`, and each of those was seen to fail against `a7c6698`.

1. **"Sent the text back" when the app had not taken it.** The answer to a
   report carrying a result was ignored. With the document closed in Magic
   ReWrite, or the app shut, during the last humanization, the notification
   still said "Humanization complete: Sent the text back to Magic ReWrite", and
   in a longer one-round job the remaining parts were humanized for nobody, each
   using one of the day's runs. Now the job ends there with the message the
   second round already used for this: "Magic ReWrite is no longer waiting for
   this text."
2. **A job failed in a tab where a run had been stopped.** The Stop was
   remembered, so a job arriving later in that same tab reported every part as
   "The StealthWriter Humanizer did not open." It is now forgotten when a job
   starts. The app opens a new tab each time, so this needs the job's address to
   be opened in the old one.
3. **The wrong reason in a notification.** When one part's second round failed
   and a later part's worked, the message explained the failure with the later
   part's outcome: "A part went back to Magic ReWrite with only the first round
   done. All 2 sentences are green." It now gives the failed part's own reason.
4. **A run that could never end.** After choosing a green option the script went
   on to whatever was still red. If StealthWriter did not apply the choice, that
   was the same sentence, for ever, with the popup counting "Sentence 57 of 3".
   It now gives up on that sentence after 5 choices, the limit used everywhere
   else, and counts it as red. Whether the live page ever does this is not known.
   When a choice is applied, nothing is different.

No file was split and no function moved: the three scripts can be tested as they
are. Nothing changed in the look or the wording, and the two requests to Magic
ReWrite are as they were.

## Left alone, and why

Behaviour that is the author's to decide. The first three were reproduced
against the stand-in page.

- **The limit screen outlives the limit.** When a run ends with "Daily
  humanization limit reached", that tab's popup goes on showing it, without a
  button, after the reset too, until the page is reloaded. The fresh numbers
  could clear it, but the same screen also covers the case where StealthWriter
  refuses although its numbers say there are runs left, and there it must stay.
- **The first of two rounds does not notice that the app has stopped waiting.**
  Only the second round checks before each part. Close the document during the
  first and its remaining parts are still humanized, and the second tab then
  stops at once. The check is deliberately limited to the second round in the
  code (`pass > 1`); removing that condition would save the runs.
- **While a job waits for the page, or between two parts, the popup shows the
  page as if nothing were running.** Its Start button is ignored then, which is
  right, but it does not say so.
- **A job that arrives in a tab that is busy is dropped.** The app says after 30
  seconds that the text was not picked up.
- **A tab opened before the extension was installed gets `content.js` but not
  `hide-toasts.css`,** so its toasts show until it is reloaded.
- **Wording:** "This extension only works on the StealthWriter.", "All 1
  sentences are green.", and a one-part job whose text kept red sentences is
  announced as "Humanization complete".

## Notes for whoever is next

- **An open question:** Magic ReWrite opens the default browser,
  but a Paid job needs the browser that is signed in to the paid plan.
- **No em dash, en dash or single-character ellipsis in any file**, a rule of the
  author's. `tests/manifest.test.js` checks it, this file included. Write such a
  character in a test with `String.fromCharCode`.
- **When it stops working on the live site,** start with "How it reads the page"
  in the README. Correct `content.js` and `tests/support/humanizer.js` together,
  or the tests will go on describing the old page.
- A tab that Chrome opens for the second round is found by its id, kept in the
  background script's memory. The first tab's question every second is what keeps
  that script from being unloaded meanwhile; do not make it less frequent than
  every 30 seconds.

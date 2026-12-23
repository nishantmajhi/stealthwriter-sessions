# StealthWriter Sessions

A Chrome extension (Manifest V3) for the StealthWriter Humanizer at
`https://stealthwriter.ai/dashboard/humanizer`.

The Humanizer is a web page that takes your text and gives back a reworded
version. It colours every sentence of that result: green for one it is
satisfied with, red for one it is not. Clicking a sentence opens a "Choose
alternative" window with other wordings, each with its own green or red dot.
Getting a long text entirely green by hand means doing that for every red
sentence, one after another.

This extension does that work. It humanizes your text, then goes through the
result until every sentence is green:

1. **Humanize.** If the Humanized Result is empty, it clicks Humanize and
   waits for the result.
2. **Fix red sentences.** It opens each red sentence's "Choose alternative"
   window and picks a green option. It never picks "Original", or an option
   that is a copy of the Original's text. When no green option is offered,
   it clicks "New alternatives" and looks again, up to 5 times per sentence.
   A sentence that is still red after that is left as it is, and counted,
   and the run goes on to the next steps.
3. **Replace unchanged sentences** (only for Magic ReWrite text from
   Extract Highlighted). A green sentence of 4 or more words that still
   reads exactly like your input is swapped for a green rewrite. Shorter
   lines are usually headings and are left alone. This step opens every such
   sentence, which is slow, so ordinary runs from the popup skip it. When a
   popup run finishes without it, the popup offers **Check for unchanged
   sentences**, which runs it on the result.
4. **Remove dashes.** Green options without em or en dashes are always
   preferred. A green sentence that still has one is swapped for a green,
   dash-free option when one turns up within 5 "New alternatives".

It needs a StealthWriter account that you are signed in to in the same
browser. Each humanization counts towards that account's daily number, just as
if you had pressed the button yourself. Choosing alternatives does not press
Humanize again.

Version 1.0.0.

## Install

1. Open `chrome://extensions` (in Edge, `edge://extensions`) and turn on
   **Developer mode**.
2. Click **Load unpacked** and choose this folder.
3. Pin StealthWriter Sessions from the puzzle-piece menu so its bat icon is
   on the toolbar.

There is nothing to build: the browser runs the files in this folder as they
are. After changing any of them, click the reload arrow on the extension's
card, then reload any open StealthWriter tab. Chrome keeps running the old
copy until both are reloaded.

## Using it

Sign in to StealthWriter, open the Humanizer, put your text in the input box
and click the extension's icon. The popup checks the page and shows one of:

| Popup says | What it means |
|---|---|
| Not available on this page | You are not on StealthWriter. **Open Humanizer** takes you there. |
| Open the Humanizer | You are on StealthWriter, but not the Humanizer. |
| Can't reach the page | The page did not answer the extension. **Reload page** usually helps. |
| Humanizer not found | The editor is not on the page, most often because you are signed out. |
| No text detected | The input box is empty. **Paste from clipboard** fills it. |
| Daily humanization limit reached | Your plan's runs for today are used up. Shows when they reset. |
| Result is empty | **Humanize & fix** humanizes first, then fixes the result. |
| Fix N red sentences | There is a result with red sentences. The green button below it does the next step and leaves the red sentences as they are: **Remove dashes** while there are any, then **Check for unchanged sentences**. |
| Try N red sentences again | The last run left some red. Running again often finds new options. The green button below it does the next step without them; dashes the last run could not remove do not hold back the check. |
| Replace N unchanged sentences | A run that was looking for unchanged sentences ended before it had replaced them all. |
| Remove dashes from N sentences | Green sentences that still contain an em or en dash. |
| All N sentences are green | Nothing left to do. If the run skipped the unchanged-sentence step, **Check for unchanged sentences** runs it now. |
| The run didn't finish | Something went wrong; the reason is below it. **Try again** starts over. |

While it works, the popup shows the steps, the sentence it is on, and a
**Stop** button. The run carries on at full speed in a background tab or
with the popup closed, and a Windows notification says when it has finished.
Clicking the notification brings the tab back. A run you stop yourself sends
no notification.

The extension also hides StealthWriter's own pop-up messages (toasts).

## Magic ReWrite

Magic ReWrite is a separate Windows app that takes the body text out of a Word
document, has it revised elsewhere, and writes the revision back. It can send
its text here and get the result back without the clipboard. Press **Invoke
Extension** on the app's File tab:

1. The app keeps the parts that have no revised text yet, starts a small
   server that only this computer can reach (`127.0.0.1`, on a port Windows
   picks), and opens the Humanizer at `#mrw=<port>.<token>`.
2. The extension reads that address, removes it from the address bar so a
   reload does not send the job again, and fetches the parts from the app.
3. Before each part it chooses the Humanizer settings the app asked for:
   **Ghost Pro** when the app's File tab is on Paid, **Ghost Mini** on Free,
   and **Level 10** plus the unchanged-sentence step when the app used
   Extract Highlighted, otherwise the usual **Level 8** without it. The model
   is matched by name, so a new Ghost version still works. On the Free plan
   Ghost Pro is locked: every part is then reported as failed, with a note to
   use the browser signed in to a paid plan or to set the app to Free. The
   settings stay as chosen afterwards.
4. Each part is put in the input box, humanized and fixed as above, and its
   result goes straight back to the app, which fills in the matching canvas.
   The result is the text exactly as StealthWriter's Copy button would copy
   it, paragraph breaks included.
5. Unless the text came from Extract Highlighted, the app asks for **two
   rounds**. The first tab then keeps its results instead of sending them.
   When every part is done it opens the Humanizer in a second tab, which puts
   in each first result, humanizes and fixes it again with the same settings,
   and sends that to the app. The text passes through the extension, not the
   clipboard. Each part uses two of the day's humanizations. If a part's
   second round fails, the app gets its first result, marked as such.
6. If a part fails, the app is told why. After the daily limit or a Stop,
   the remaining parts are reported as not done. If the app does not take a
   result, because its document was closed or sent again, the job ends there
   and the notification says so.

The token is random and new for every job, and the app accepts reports only
for the latest one. The requests are made by the extension's background
script, because a web page cannot reach the app.

The Free plan takes up to 1,000 words per run. A longer part is reported as
too long; set Magic ReWrite to **Free** so it splits the text into parts that
fit.

### What goes over the wire

Two requests, both to `http://127.0.0.1:<port>`. The port is 1024 to 65535 and
the token is 32 lowercase hex digits; anything else is not asked for.

`GET /mrw/job/<token>` gives the job:

```json
{
  "app": "magic-rewrite",
  "parts": [{ "index": 0, "text": "..." }],
  "settings": { "model": "mini", "level": 8, "checkOriginal": false, "passes": 1 }
}
```

`model` is `mini` or `pro`, `level` is 1 to 10, and `passes` is 1 or 2.

`POST /mrw/job/<token>/report`, as JSON, says how one part is going:

```json
{ "index": 0, "state": "done", "pass": 1, "text": "...", "message": "All 2 sentences are green." }
```

| `state` | When | Carries |
|---|---|---|
| `working` | A part is starting, once per round. | `pass` |
| `done` | Every sentence is green. | `pass`, `text`, `message` |
| `partial` | Some sentences stayed red. With `pass` 1 in a two-round job: the second round failed and this is the first round's text. | `pass`, `text`, `message` |
| `error` | There is no text for this part. | `message`, the reason |

The other side is `extension.go` in Magic ReWrite. `tests/protocol.test.js`
pins this side: a change that fails it needs a matching change in the app.

## Permissions

| Permission | Why |
|---|---|
| `https://stealthwriter.ai/*`, `https://app.stealthwriter.ai/*` | Runs on StealthWriter's pages, does its work on the Humanizer, and reads your daily usage from that page. |
| `http://127.0.0.1/*` | Talks to the Magic ReWrite app on this computer only. |
| `scripting` | Adds the page script to a StealthWriter tab that was open before the extension was installed. |
| `clipboardRead` | The popup's **Paste from clipboard** button. |
| `notifications` | The Windows notification when a run finishes. |

The extension has no server of its own and collects nothing. Your text goes to
StealthWriter, as it does when you use the page yourself, and to Magic ReWrite
if that sent it. Nothing is sent anywhere else, and nothing is stored.

## How it is put together

| File | What it does |
|---|---|
| `manifest.json` | Name, version, permissions, icons. |
| `content.js` | Runs on StealthWriter's pages: reads the page, clicks Humanize, picks alternatives, runs Magic ReWrite jobs, and reports progress. |
| `background.js` | Keeps timers at full speed in hidden tabs, shows notifications, makes the requests to Magic ReWrite, and hands a job from the first tab to the second. |
| `popup.html`, `popup.css`, `popup.js` | The toolbar popup. |
| `hide-toasts.css` | Hides StealthWriter's toasts. |
| `icons/` | The bat icon at 16, 32, 48 and 128 px. |
| `tests/` | The tests. The browser does not load them. |

A browser extension is several small programs that cannot see each other's
variables and talk by sending messages. Each one here is where it is because
of something only that place can do:

- **`content.js`** is the only part that can see the page, so everything about
  the run lives there: which step it is on, what is left, whether Stop was
  pressed. There is no API to call. It reads the page and clicks it as you
  would.
- **`background.js`** is not tied to a tab. Chrome slows the timers of a
  hidden tab to as little as one a minute, but not this script's, so every
  pause in a run is a message asked of the background script and answered
  when the time is up. It is also the only part allowed to call the app.
- **`popup.js`** keeps nothing of its own. It is started afresh each time the
  popup opens, asks the page how things stand, and draws that. This is why a
  run does not depend on the popup being open.

| Message | From, to | Meaning |
|---|---|---|
| `sw-ping`, `sw-start`, `sw-stop`, `sw-paste` | popup, page | How do things stand; start; stop; fill the input box. Each is answered with the run's status and what is on the page. |
| `sw-status` | page, popup | The run moved on. |
| `sw-sleep` | page, background | Answer after this many milliseconds. |
| `sw-finished` | page, background | Show the notification. |
| `mrw-job`, `mrw-report` | page, background | Fetch a job from the app; send it a report. |
| `mrw-second-open`, `-take`, `-taken`, `-cancel` | page, background | Open the second tab with a job; the second tab takes it; the first asks if it did, or withdraws it after 60 seconds. |

## How it reads the page

These match the live Humanizer and are the first things to check if
StealthWriter changes its page:

- The result is the box under the "Humanized Result" heading. Each sentence
  is a `span[role="button"]` tinted `bg-red-*` or `bg-emerald-*`, inside one
  `whitespace-pre-wrap` box that also holds the spaces and paragraph breaks.
- The input is the page's `textarea`, controlled by React: the text is set
  through the browser's own setter and followed by an `input` event, or React
  does not notice it.
- The model switch is a row of `[role="tab"]` buttons, "Ghost 5.2 Mini" and
  "Ghost 5.2 Pro", with `aria-selected`; on the Free plan Pro has
  `aria-disabled="true"`. The levels are `[role="radio"]` buttons labelled
  "Level 1" to "Level 10", with `aria-checked`.
- The alternatives window is `[role="dialog"]`. Each option is a
  `button.group` whose first line is its label ("Option N" or "Original")
  and whose `.rounded-full` dot is `bg-red-500` or `bg-emerald-500`. "New
  alternatives" reads "Generating..." while it works.
- Daily usage comes from the page's own data, `"humanize":{"used":N,"limit":M}`,
  fetched fresh before each humanization. The reset time comes from the
  "resets at 5:45 AM (19h 2m)" line. StealthWriter's "Daily humanization
  usage reached" window is caught too, in case the numbers are stale.
- Pasting new text does not clear an old result, so when Magic ReWrite sends
  text the extension clicks Humanize and waits for a result that differs
  from the one before.

## Tests

They need Node.js 22 or later and no packages:

```sh
npm test
```

They take a few seconds and never open a browser or a website. The real
`background.js`, `content.js` and `popup.js` run unmodified in `node:vm`,
connected to each other, against stand-ins in `tests/support/`:

| File | Stands in for |
|---|---|
| `clock.js` | Time. A two-minute timeout passes at once, and in the same order every run. |
| `dom.js` | The few parts of the DOM the page script uses. |
| `humanizer.js` | StealthWriter's page, as described under "How it reads the page". |
| `magic-rewrite.js` | The app's server, with the same addresses and refusals as `extension.go`. |
| `browser.js` | Chrome: tabs, messages, notifications, the popup's window. |

| Tests | What they cover |
|---|---|
| `manifest.test.js` | Every file named exists, and every permission is used. |
| `background.test.js` | The timer, the notifications, the hand-over to the second tab. |
| `protocol.test.js` | The agreement with Magic ReWrite. |
| `run.test.js` | One run: humanize, red, unchanged, dashes, Stop, the limits. |
| `job.test.js` | Magic ReWrite jobs, with one round and with two. |
| `popup.test.js` | Which screen the popup shows, and what its buttons do. |

They show what the extension does with a page of the shape described above.
They cannot show that the live page still has that shape: when StealthWriter
changes it, the tests go on passing and the extension stops working.
`EXTENSION_DIR=<folder> npm test` runs the same tests against another copy of
the extension.

## Licence

Free for personal, non-commercial use. You may use, study and modify this
software for yourself, but you may not use it commercially, and you may not
share or publish it, in its original form or modified. See [LICENSE](LICENSE)
for the full terms.

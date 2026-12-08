# criti Chrome extension: privacy policy

_Last updated: 2026-12-08_

The criti extension is a side panel for GitHub pull requests. It talks to one
criti server, the one you connect it to, and to the voice service that server is
set up with. That server is either:

- **criti cloud** (https://criti.strikelabs.tech), the hosted criti run by the
  extension's author, when you press "Sign in with GitHub". What criti cloud
  keeps and where it goes is in its own notice:
  https://criti.strikelabs.tech/privacy
- **a criti server you run yourself**, when you paste its link. The extension's
  author then receives nothing.

## What the extension handles, and where it goes

| Data | Why | Where it goes |
| --- | --- | --- |
| The address of the criti server you connected, with its access token | So the panel can reach it | Saved in Chrome's local extension storage on your computer. Sent only to that server. |
| The URL of the pull request in the current tab | To start or resume an interview on that PR | Sent only to that server. |
| Session ids for PRs you were interviewed on | To pick an interview up where you left it | Saved in Chrome's local extension storage. |
| Your answers: microphone audio, or typed text | The interview itself | Audio goes over WebRTC straight to the voice service the server is set up with (OpenAI, or an Azure OpenAI endpoint), using a short-lived key the server issues. Typed text and transcripts go to the server. |

Signing in to criti cloud opens GitHub's own sign-in page in a window Chrome
controls; the extension never sees your GitHub password or GitHub token, only
criti cloud's token for your account.

The extension uses the microphone only while you are in an interview you
started, and only after you allow it.

The content script on GitHub pull request pages reads nothing from the page.
It only scrolls the diff to a file the interviewer names and outlines it.

## What it does not do

- No analytics, tracking, ads or telemetry.
- No data is sold or shared with anyone, and none is used for any purpose other
  than the interview you start.
- Nothing is sent to the extension's author, unless you sign in to criti cloud,
  which the author runs.

What a server you run yourself and your voice provider do with the data is
governed by how you set up that server and by that provider's own terms.

## Removing your data

Removing the extension deletes everything it saved in Chrome. Interview records
live on the server: on criti cloud, "Delete my account" at
https://criti.strikelabs.tech/account deletes them; on your own server, they are
under your control.

## Contact

Questions: email michael@michaelnusair.site, or open an issue at
https://github.com/MichaelNusair/criti/issues.

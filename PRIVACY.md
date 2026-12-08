# criti Chrome extension: privacy policy

_Last updated: 2026-12-08_

The criti extension is a side panel for GitHub pull requests. It talks to a
criti server that **you** run, and to the voice service that server is set up
with. The extension's author runs no server, collects nothing, and receives
nothing from it.

## What the extension handles, and where it goes

| Data | Why | Where it goes |
| --- | --- | --- |
| The link to your criti server, with its access token | So the panel can reach your server | Saved in Chrome's local extension storage on your computer. Sent only to that server. |
| The URL of the pull request in the current tab | To start or resume an interview on that PR | Sent only to your criti server. |
| Session ids for PRs you were interviewed on | To pick an interview up where you left it | Saved in Chrome's local extension storage. |
| Your answers: microphone audio, or typed text | The interview itself | Audio goes over WebRTC straight to the voice service your server is set up with (OpenAI, or an Azure OpenAI endpoint), using a short-lived key your server issues. Typed text and transcripts go to your criti server. |

The extension uses the microphone only while you are in an interview you
started, and only after you allow it.

The content script on GitHub pull request pages reads nothing from the page.
It only scrolls the diff to a file the interviewer names and outlines it.

## What it does not do

- No analytics, tracking, ads or telemetry.
- No data is sold or shared with anyone, and none is used for any purpose other
  than the interview you start.
- Nothing is sent to the extension's author.

What your criti server and your voice provider do with the data is governed by
how you set up that server and by that provider's own terms.

## Removing your data

Removing the extension deletes everything it saved in Chrome. Interview records live on your criti server, under your control.

## Contact

Questions: email michael@michaelnusair.site, or open an issue at
https://github.com/MichaelNusair/criti/issues.

# Publishing the extension to the Chrome Web Store

## Build the upload

```bash
npm run build:extension      # → dist/criti-extension-<version>.zip
```

`extension/manifest.json` and `package.json` must carry the same version; the
build stops if they differ. Every new upload needs a higher version than the
last one the store accepted.

## One-time setup

1. Register at https://chrome.google.com/webstore/devconsole (one-time $5 fee).
2. Verify the contact email in **Account**.
3. Host `PRIVACY.md` at a public URL. The store's reviewers must be able to open
   it, so a file in a private repo does not work.

## Store listing

**Name:** criti

**Summary** (132 characters max):

> Explain the PR out loud before you merge it. A side panel on GitHub pull requests that interviews you, by voice or text.

**Description:**

> criti is a sharp interviewer for your own pull requests. Open a PR on GitHub,
> open the criti side panel, and explain the change out loud, the way you would
> to a new teammate. criti asks what it does, how, what could break, and what you
> checked, and points the diff at the file it is asking about. When you stop, it
> grades the explanation and talks it over with you.
>
> Sign in with GitHub to use criti cloud, the hosted criti
> (https://criti.strikelabs.tech), or connect it to a criti server you run
> yourself (https://github.com/MichaelNusair/criti) by pasting the link
> `criti serve` prints. No tracking.

**Category:** Developer Tools
**Language:** English

**Graphics:**

- Icon: 128×128, already in the zip (`extension/icons/icon-128.png`).
- At least one screenshot, 1280×800 or 640×400: the side panel open beside a PR.
- Small promo tile, 440×280: optional but recommended.

## Privacy practices tab

**Single purpose:**

> Interviews the user about the GitHub pull request in the current tab, so they
> check that they understand it before merging.

**Permission justifications:**

| Permission | Justification |
| --- | --- |
| `sidePanel` | The whole interface is a side panel beside the pull request. |
| `storage` | Saves the address and access token of the criti server the user connected (criti cloud or their own), and the session for each PR, on the device. |
| `identity` | "Sign in with GitHub" for criti cloud: `launchWebAuthFlow` opens GitHub's sign-in and receives criti cloud's token at the extension's own redirect address. |
| `tabs` | Reads the active tab's URL to see which pull request the user is on, and to follow them when they switch tabs. |
| Host `http://127.0.0.1/*`, `http://localhost/*` | The user's criti server usually runs on their own machine; the panel calls its API there. |
| Optional host `https://*/*` | Requested at run time, for one origin only: `https://criti.strikelabs.tech` when the user signs in to criti cloud, or the user's own server when it is on a remote HTTPS address (a dev VM or a proxy). Never requested otherwise. |
| Content script on `https://github.com/*/*/pull/*` | Scrolls the diff to the file the interviewer asks about and outlines it. It reads nothing from the page. |

**Remote code:** No. All JavaScript ships in the package.

**Data usage:** tick what the extension handles:

- Authentication information: the access token for criti cloud or the user's own server.
- Website content: the pull request URL, sent to that server.
- Personal communications: the user's spoken or typed answers, sent to that
  server and its voice provider.

Then certify all three statements: data is not sold, not used for unrelated
purposes, and not used for creditworthiness or lending.

**Privacy policy URL:** the public URL of `PRIVACY.md`, which links criti
cloud's own notice at https://criti.strikelabs.tech/privacy.

## Visibility

- **Public**: anyone can find and install it.
- **Unlisted**: only people with the link can install it. Same review.
- **Private** (Google Workspace publishers only): only your domain's users.

Review usually takes a few days. Broad host permissions, even optional ones,
can make it take longer.

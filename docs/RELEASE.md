# What a public release would take

vibes is public as source only (D-065): whoever wants it clones the repository and builds it. This page lists what stands between that and an app a stranger installs in a minute and trusts, and what Melih has decided about it (D-067). Its first two steps are built (D-068, D-069, 2026-12-18); the rest is not, and until it is, "source only" stays the rule.

Written on 2026-12-17. Homebrew's rule about Gatekeeper and YouTube's audit forms were looked up that day. The Apple Developer Program's price, and what macOS does with an app that is not notarized, are from memory. All of it must be checked again before acting on it. "D-0xx" is an entry in `docs/DECISIONS.md`.

## What a new user meets today

1. **A build.** They need git, Node 26 and a terminal: `git clone`, `npm ci`, `npm run package`. `npm run signing:create` is optional and asks for their login password.
2. **The first-run setup:** a welcome, macOS's question about Spotify, and a field for a YouTube API key (`src/main/setup.ts`).
3. **The key.** They create a Google Cloud project, enable the YouTube Data API, make a key and paste it. For someone who is not a developer this is the hardest step by far.
4. **No updates.** A new version is `git pull` and another build.

What is already there: the icon, a disk image with the app beside the Applications folder (`npm run package:dmg`), the hardened runtime and its entitlements, the text macOS shows when it asks about Spotify, the menu bar, open at login, settings, and the key stored encrypted.

## What makes an app look official on a Mac

1. It opens without a warning.
2. It installs in one step.
3. It does something before it has been configured.
4. It keeps itself up to date.
5. It says who made it and what it does with your data.

The sections below take these in turn. The first decides most of the rest.

## 1. Opening without a warning: Developer ID and notarization

macOS quarantines anything downloaded. An app that Apple has not notarized is refused, and since macOS 15 the only way past is System Settings > Privacy & Security > Open Anyway. No install method hides that: a build made elsewhere either is notarized or looks broken.

**What it takes:**

- **An Apple Developer Program membership,** US$99 a year for an individual. The app is then signed "Developer ID Application: _legal name_ (team ID)", so the developer's legal name shows in the signature.
- **In `electron-builder.yml`:** sign with that identity and turn `notarize` on. The hardened runtime and the entitlements are there already; `disable-library-validation` is there for ad-hoc signing (`build/entitlements.mac.plist`); whether the Developer ID build can do without it is to be tried. Without the certificate a build keeps working as now (D-055), so a fresh clone still builds.
- **Credentials for Apple's notary service,** kept in the keychain of the Mac that builds, or as secrets of a GitHub Actions workflow on a macOS runner. Start on the Mac; move to CI when releases become routine.
- **A check of the result:** `spctl` and `stapler` accept it, `npm run smoke -- packaged` passes on the notarized app, and the Referer still gets a video from YouTube (the bundle ID does not change).

**What changes on the development Mac:** a new signature is a new app to macOS. It asks once more for the permission to control Spotify, and the stored YouTube key may have to be pasted again (D-055).

**Size of the work:** about a day, after Apple has confirmed the membership, which can take from hours to days.

## 2. Installing in one step

| Way                                  | What the user does                        | Needs                                      |
| ------------------------------------ | ----------------------------------------- | ------------------------------------------ |
| Disk image on GitHub Releases        | Downloads it, drags vibes to Applications | Notarization                               |
| Homebrew cask in a tap of one's own  | `brew install --cask <user>/tap/vibes`    | Notarization, a release to point at        |
| Homebrew's own cask repository       | `brew install --cask vibes`               | The same, and Homebrew's bar for inclusion |
| An installer that builds on your Mac | Pastes one line into a terminal, waits    | git and Node 26 on the user's Mac          |

- **GitHub Releases** would reverse "no releases" in D-065, and needs the duties in section 5 first. The disk image exists; a release adds a version number (it is `0.0.0` today), a tag and notes.
- **A tap** is a repository named `homebrew-tap` with one short file that names the release and its checksum. Each release changes two lines of it, which a script can do.
- **Homebrew's own repository** takes only apps that pass Gatekeeper: casks that do not are being disabled, with 2026-09-01 as the reported date. It also expects an app to be known already, so the tap comes first.
- **An installer that builds on the user's Mac** is the one terminal install that needs no Apple account, because an app built locally is not quarantined. A script clones a tagged version, runs `npm ci` and `npm run package`, and copies the app to Applications. It stays within "source only". Its cost is the look: a terminal full of npm's output, some minutes of waiting, Node as a requirement, and a signature that changes with every update, so macOS asks about Spotify again each time (D-013) unless the user also makes a certificate.
- **The Mac App Store** is not considered. Reading another app through Apple events inside the App Store's sandbox needs an exception; this was not looked into further.

## 3. Doing something before it is configured: the YouTube key

This, not the install, is where most new users would stop.

**Keep "bring your own key", and make it painless.** This is what the architecture and YouTube's rules assume: no credentials in an open-source project, one Google Cloud project per client (D-031).

- The app is useful before the key: covers, lyrics, and a video where a free source links to one. The setup should say so and let the key wait.
- The key step becomes a short guide: three steps, each with a button that opens the right page of the Google Cloud console, and an answer at once whether the pasted key works.
- The settings show what the key has left today.
- M8, demo mode, belongs here: sample tracks that need no Spotify would let the first screen show what vibes does before it has asked for anything.

**Or one shared key, so that users need none.** That is a different project:

- The key cannot be in the app or the repository, so a small server has to hold it. That breaks "no backend server".
- 100 searches a day would be shared by everyone. More takes YouTube's compliance audit and a quota extension. The audit looks at exactly the two open questions, the muted video in sync with other audio (D-017) and scoring videos (D-031), and may say no.
- It brings running costs, abuse to guard against, and a privacy policy that covers a server.

## 4. Keeping itself up to date

YouTube's policies want an installed client to be "capable of being remotely updated" (D-031, point 4).

- **A notice:** once a day the app asks GitHub for the latest release and says when there is a newer one, with a link. One request, one new host in the allowlist, no new dependency.
- **Homebrew:** `brew upgrade --cask vibes` for those who installed that way.
- **Updating itself** with `electron-updater`: needs a signed build, a zip beside the disk image and an update feed in the release. It adds a dependency, which the architecture rules ask about first.

The notice and Homebrew are enough to start with.

## 5. Saying who made it and what it does: before any build is shared

- **The three duties of D-031, point 3,** are met since D-068: a link to YouTube's Terms of Service, a privacy policy the user accepts (`PRIVACY.md`, on the welcome step), and YouTube named as the source of what is shown.
- **The two open policy questions** (D-017, D-031 point 1). Sharing builds raises what is at stake compared with sharing source. They are for YouTube to answer.
- **The bundle ID** is `io.github.meliherduran.vibes`, and YouTube and macOS know the app by it. D-028 says not to change it lightly once a build has left the Mac, so the first shared build is the last easy moment.
- **TheAudioDB's terms** read again: the app uses its free public key (D-032), which may not be meant for an app many people install.
- **Names and logos:** no Spotify or YouTube logo in the icon or on a page, and the "not affiliated" line wherever the app is described.
- **An About window** with the version, the license, the credits the data sources ask for, and the links above. Done (D-068).
- **For the repository:** a changelog, where to report a security problem, and a template for bug reports that asks for the trace, which never names a track.

## 6. The page people land on

A download button and the one-line install at the top of the README, and perhaps a one-page site on GitHub Pages: the name, a recording, the download, how it works, what is sent where. Its look and words are Melih's.

## 7. Which Macs

Builds are for Apple Silicon only, and the app was tested on macOS 27 only. A universal build for Intel Macs doubles the download (the app is about 260 MB unpacked) and needs an Intel Mac to test on. Stay with Apple Silicon and say so.

## Decided on 2026-12-17 (D-067)

- **It is for people who find it on GitHub:** at ease with a terminal, and able to make a YouTube API key of their own.
- **A signed and notarized app, installed with Homebrew or from a disk image.** That means the Apple Developer Program, and GitHub Releases once the duties of section 5 are met. The installer that builds on the user's Mac is not built.
- **Everyone brings their own key,** and the setup guides them to it. No shared key, no server.
- **YouTube is asked the two policy questions** while the work goes on. The message is drafted in [`YOUTUBE-QUESTIONS.md`](YOUTUBE-QUESTIONS.md), for Melih to send. He decides about sharing builds when the answer is there, or after a wait he sets.

## The order of the work

1. **The duties of section 5,** the About window, and real version numbers. Done (D-068): the three duties, the About window and version 0.1.0. The changelog, the security contact and the bug-report template are still to do.
2. **The key step of the setup,** as in section 3. Done (D-069).
3. **M8, demo mode,** as the first thing a new user sees. Built (D-070): "Agree and watch a demo" on the welcome step. Its two offsets are still to be measured.
4. **Signing and notarization.**
5. **A first release, and the tap:** `brew install --cask <user>/tap/vibes`.
6. **The update notice.**
7. **The landing page.**

Steps 1 to 3 need nothing from outside. Step 4 waits for the membership, and step 5 for Melih's word on the policy questions.

**Only Melih can do these:**

- Join the Apple Developer Program, and make the Developer ID certificate and the notary credentials on the Mac that builds.
- Send the message to YouTube, and say what its answer means for sharing builds.
- Create the tap's repository, or say that it may be created.

## Still open

These are Melih's. Each has a recommendation.

1. **Updates:** a notice and Homebrew (recommended), or the app updating itself.
2. **The bundle ID:** keep it (recommended, unless a domain of the project's own is planned). The first shared build is the last easy moment to change it.
3. **Intel Macs:** leave out (recommended).
4. **A landing page,** and its look.
5. **How long to wait for YouTube** before deciding without an answer.

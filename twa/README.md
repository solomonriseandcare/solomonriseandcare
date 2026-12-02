# SRCA Field on Google Play (Trusted Web Activity)

Build spec 17.8 (extra credit, optional). The Android app is a thin wrapper, a Trusted
Web Activity (TWA), around the field app that already runs at
`https://solomonriseandcare.org/field/`. The app has no code of its own: it opens the
live PWA full screen, so a website deploy updates the app too. A new app release is
only needed when the wrapper itself changes (name, icon, colours, version).

| Setting | Value |
|---|---|
| Package ID | `org.solomonriseandcare.field` (`TWA_PACKAGE_NAME`; it can never change once uploaded) |
| Web manifest | `https://solomonriseandcare.org/field/manifest.webmanifest` |
| Start URL and scope | `/field/` |
| Name | SRCA Field |
| Icons | `/field/icons/icon-512.png`, `/field/icons/icon-512-maskable.png` (512 × 512) |
| Colours | theme `#041e26`, background `#fbfcfa` |
| Digital Asset Links | `https://solomonriseandcare.org/.well-known/assetlinks.json`, built by the app from `TWA_PACKAGE_NAME` and `TWA_SHA256_FINGERPRINTS` (`src/routes/wellKnown.js`) |

## Current build: a sideloaded demo APK (no Google Play yet)

The team decided on 2026-12-01 not to use Google Play for the Friday demo. Instead a
signed APK is installed directly on a few Android phones. The Play steps below still
apply when SRCA publishes the app.

| Item | Value |
|---|---|
| Host the app opens | `preview-rl9vjv.solomonriseandcare.org` (the hidden preview; `solomonriseandcare.org` itself is not live yet) |
| Package ID | `org.solomonriseandcare.field` (the same as the planned Play app, so a later build signed with the same key installs over it) |
| Version | versionCode 2, versionName 2 |
| Bubblewrap | 1.28.1, `twa/twa-manifest.preview.json` (copy of the project's `twa-manifest.json`); location delegation on, because the field app records where visits happen |
| Signing key | `android.keystore`, alias `android`, created 2026-12-01. **Kept outside git**, with its passwords in the team's password manager. Losing it means installed phones cannot take updates. |
| Certificate SHA-256 | `2A:34:F3:44:35:41:CD:A5:9A:A7:E3:76:51:9F:00:8B:21:84:C8:FE:14:8E:F8:FC:43:DA:78:DC:1A:DC:15:39` |

To make the app open full screen (no address bar), put that fingerprint in the
Beanstalk property `TWA_SHA256_FINGERPRINTS` (see section 5). Until then the app works
but shows a small address bar, because the site's `assetlinks.json` lists no key.

**Installing on a phone.** Send `SRCA-Field-preview-v2.apk` by a private link or USB.
On the phone, open it, allow "Install unknown apps" for the app you opened it from
(Files, Drive or Chrome) when Android asks, and choose Install. Play Protect may warn
that the app is from an unknown developer; choose to install anyway. iPhones cannot
install APKs: open the field app in Safari and choose Share > Add to Home Screen.

**Rebuilding for the real domain at launch.** Change `host` (and the URLs) in
`twa-manifest.json` to `solomonriseandcare.org`, run `bubblewrap update` and
`bubblewrap build` with the same key, and reinstall. The package ID and key stay the
same, so the fingerprint in `TWA_SHA256_FINGERPRINTS` does not change.

## Account facts to plan around

- A **personal** Play Console developer account needs **identity verification**,
  which can take a few business days. There is a one-time registration fee (US$25 in
  `../docs/infrastructure.md`); check the current amount when signing up.
- The account owner must also **verify a real Android phone** in the Play Console app.
- **New personal accounts must run a closed test with at least 12 testers opted in
  for 14 consecutive days before they can apply for production.** This applies to
  personal accounts created after 13 November 2023. A tester who opts out and back in
  restarts the 14 days.
- **Internal testing has no such requirement.** Google's help page lists no access
  requirements for it, and builds usually reach testers within seconds of being added.

**So for the Friday demo, use the internal testing track.** Start the account and
identity verification now; it is the step most likely to take longer than the rest.
If the account is not verified in time, demo the signed APK installed directly on the
phone (step 3 below) or install the PWA from Chrome (**Install app**). Both work
without Play.

Production on Play needs a closed test (12 testers, 14 days) first. That is after the
course.

## Before building

1. The site is live over HTTPS at the custom domain (`infra/README.md`, steps (g) and
   (h)). A TWA cannot wrap the `*.elasticbeanstalk.com` name: the certificate and the
   asset links are for `solomonriseandcare.org`.
2. The field PWA is installable. In desktop Chrome, open
   `https://solomonriseandcare.org/field/`, then DevTools → **Application** →
   **Manifest**: no installability errors, the service worker is active, and the 512 px
   maskable icon shows.
3. `https://solomonriseandcare.org/.well-known/assetlinks.json` answers with JSON over
   HTTPS, without a redirect. Until fingerprints are set it lists none.

## 1. Install Bubblewrap

Use a developer machine (not CloudShell), with Node.js 18 or later (the project uses
Node 24). Do not install it with `sudo`.

```bash
npm i -g @bubblewrap/cli
```

On the first run Bubblewrap offers to download the JDK and the Android SDK it needs.
Accept, and read and accept the Android SDK licence when the build asks.

## 2. Create the Android project

Work in a folder **outside this repository**: the folder will hold the signing key
(`android.keystore`), which must never be committed.

```bash
mkdir -p ~/srca-field-twa && cd ~/srca-field-twa
bubblewrap init --manifest https://solomonriseandcare.org/field/manifest.webmanifest
```

Bubblewrap reads the manifest and asks to confirm each value. Use the table at the top:
domain `solomonriseandcare.org`, URL path `/field/`, package ID
`org.solomonriseandcare.field`, display mode standalone, orientation portrait, the
512 px icon and the maskable icon.

It then asks for a **signing key** and offers to create a new keystore. Create it
(`./android.keystore`, alias `android`). This key is the **upload key**: with Play App
Signing, Google signs the app that phones install with its own **app signing key**,
and the upload key only proves uploads come from you. Store the keystore file and both
passwords in the team's password manager. Losing the upload key means asking Google
support to reset it.

## 3. Build

```bash
bubblewrap build
```

To avoid typing passwords, set `BUBBLEWRAP_KEYSTORE_PASSWORD` and
`BUBBLEWRAP_KEY_PASSWORD` in the shell first. The build writes:

- `app-release-bundle.aab`: upload this to Play.
- `app-release-signed.apk`: signed with the upload key, for installing directly on a
  test phone with USB debugging (`bubblewrap install`).

For a later release, bump the version (`bubblewrap update`, which raises the version
code), build again and upload the new `.aab`.

## 4. Play Console: internal testing

Menu names in Play Console change from time to time; these were current when written.

1. **Create app**: name "SRCA Field", type App, Free. Complete the declarations.
2. **Test and release → Testing → Internal testing → Create new release.** New apps
   use Play App Signing: Google creates and keeps the app signing key. Upload
   `app-release-bundle.aab`, add release notes, save and roll out to internal testing.
3. **Testers**: create an email list with the testers' Google account addresses (up to
   100) and share the opt-in link. Testers open it on their phone, accept, and install
   from the Play Store.
4. App content that Play asks for: privacy policy URL
   `https://solomonriseandcare.org/privacy`; the Data safety form (staff names and
   emails, photos, and location from the field app; no data sold or shared for ads).

## 5. Link the app to the site (assetlinks)

Chrome only opens the app full screen if `assetlinks.json` lists the SHA-256
fingerprint of the certificate that signed the installed app. **If the fingerprint does
not match, the app shows a browser address bar.**

1. In Play Console, open **Test and release → Setup → App integrity → App signing** and
   copy the **app signing key certificate** SHA-256: 32 hexadecimal pairs separated by
   colons. It is the key that signs every copy installed from Play, including the
   internal testing track.
2. Put it in the Beanstalk environment property `TWA_SHA256_FINGERPRINTS`. In AWS
   CloudShell (the variables file is from `infra/README.md` step 0.4):

```bash
(
set -euo pipefail
source ~/srca-vars.sh
FP='^([0-9A-Fa-f]{2}:){31}[0-9A-Fa-f]{2}$'
read -rp "App signing key SHA-256 (from Play Console): " APP_SIGNING
[[ "$APP_SIGNING" =~ $FP ]] || { echo "The fingerprint is not 32 hex pairs with colons."; false; }
jq -n --arg v "$APP_SIGNING" \
  '[{Namespace: "aws:elasticbeanstalk:application:environment", OptionName: "TWA_SHA256_FINGERPRINTS", Value: $v}]' \
  > ~/srca-twa-options.json
aws elasticbeanstalk update-environment --environment-name "$EB_ENV" \
  --option-settings "file://$HOME/srca-twa-options.json" --query Status --output text
for i in 1 2 3; do aws elasticbeanstalk wait environment-updated --environment-names "$EB_ENV" && break; done
curl -sS "https://$DOMAIN/.well-known/assetlinks.json" | jq .
)
```

The block checks the format first because `src/config.js` refuses to start the app if
a fingerprint is malformed. The value contains only letters, digits and colons, all
of which the Elastic Beanstalk guide allows in property values. The site serves the
file with a 5-minute cache, so allow a few minutes before step 3.

If `infra/README.md` step f.3 is ever pasted and applied again, it resets this property
to empty. Change its `TWA_SHA256_FINGERPRINTS` line to the same value first.

**Optional: the upload key too.** Only needed to open the APK from step 3 (installed
directly, signed with the upload key) full screen. Copies from Play never need it. The
upload key certificate SHA-256 is on the same Play Console page, and
`keytool -list -v -keystore ~/srca-field-twa/android.keystore -alias android` prints it
too (keytool comes with the JDK Bubblewrap installed). The app reads a comma-separated
list, but the Elastic Beanstalk guide does not list the comma among the characters
allowed in property values. So this is untested: in the block above, replace
`--arg v "$APP_SIGNING"` with `--arg v "$APP_SIGNING,UPLOAD-KEY-FINGERPRINT"` (the real
fingerprint, no spaces). The settings go in a JSON file because the AWS CLI's
shorthand syntax would split the value at the comma. If `update-environment` rejects
the value, run the block as written: the app signing key alone is what Play-installed
copies need, and the internal testing track is the way to test on a phone.

3. Check what Google sees:

```bash
curl -sS "https://digitalassetlinks.googleapis.com/v1/statements:list?source.web.site=https://solomonriseandcare.org&relation=delegate_permission/common.handle_all_urls"
```

The response must list `org.solomonriseandcare.field` with the fingerprints. Then
install the app from the internal testing link; it should open full screen with no
address bar.

## If the address bar still shows

| Cause | Fix |
|---|---|
| The app signing fingerprint is missing (only the upload key is listed) | Copies installed from Play are signed by Google's key; add it. |
| `assetlinks.json` is redirected, not JSON, or not HTTPS | It must answer `200` with JSON at exactly `https://solomonriseandcare.org/.well-known/assetlinks.json`. |
| The package name differs | `TWA_PACKAGE_NAME` must equal the package ID in the app (`org.solomonriseandcare.field`). |
| Chrome cached an earlier failed check | Clear the app's storage or reinstall it after fixing the file. |

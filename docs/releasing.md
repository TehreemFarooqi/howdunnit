# Releasing

Users build and install Howdunnit from a release tag with `npm run setup`, so the installer is made on their own PC and is unsigned. The release workflow runs every CI job on the tagged commit, packs a Windows x64 installer and a Windows arm64 installer, a Linux AppImage and deb, and an Apple silicon dmg and zip, to prove each still packs, and creates a draft GitHub release. It never publishes. A workflow dispatch builds and checks only; it cannot create a release.

Versions follow semantic versioning. A version with a hyphen, such as `0.2.0-beta.1`, is marked a prerelease.

## Steps

1. **Write the release notes.** In [CHANGELOG.md](../CHANGELOG.md), add a section headed `## [x.y.z] - YYYY-MM-DD · Title`, dated for the release. Describe what users will notice and the limitations that affect them. The draft release takes its title and notes from this section, and the workflow fails without it.
2. **Set the version.** `npm version x.y.z --no-git-tag-version` updates `package.json` and `package-lock.json` without a commit or tag.
3. **Pass the local gate** on the Node in `.nvmrc`:
   ```powershell
   npm run typecheck && npm run lint && npm run format:check && npm test && npm run build && npm run test:built
   npm run check:licenses
   ```
   Then run `npm run test:e2e` with `HOWDUNNIT_REQUIRE_KEYSTORE=1` set, as CI does, so a missing key store fails the run instead of skipping tests. The run also builds the Store flavour into `out-store/`; `out/`, which the installer packs, must stay the GitHub flavour.
4. **Merge to `main` and check CI** on that exact commit. If the push skipped CI, run the CI workflow by hand on `main`.
5. **Tag the commit and push the tag**, for example `git tag v0.1.0 && git push origin v0.1.0`. The workflow refuses a tag that is not `v` plus the `package.json` version, and a tagged commit that is not on `main`.
6. **Let the release workflow run** (`.github/workflows/release.yml`). The guard refuses a tag that is not `v` plus the `package.json` version, and a tagged commit that is not on `main`. Then every job of the CI workflow runs on the tagged commit: the full checks and end-to-end tests on Windows, Linux and macOS, x64 and Arm where the system has both; real sound through the app on Linux and macOS; and `npm run setup` on macOS, Ubuntu and Fedora, with the installed app opened. The pack jobs start only after those pass. The Windows job packs the x64 installer and then the arm64 installer, and checks each packed app with `scripts/check-package.mjs`. The two Linux jobs pack an AppImage and a deb, for x64 and for arm64, then run `scripts/check-package.mjs --platform=linux` and the native-module smoke (`scripts/smoke-native-modules.mjs`), which loads the packed ONNX binding and checks the key store. The macOS job runs on `macos-15` and packs an arm64 dmg and an arm64 zip only, then runs `scripts/check-package.mjs --platform=darwin`, the native-module smoke and `scripts/mac-package.mjs`. The draft is created only after those jobs pass.
7. **Verify the release** with [the manual checks](manual-checks.md) for each system the release packs: a clean Windows account or VM, a Linux desktop (Debian or Ubuntu for the deb, another distribution for the AppImage) and a Mac with Apple Silicon. Record the results.
8. **Publish the draft** on GitHub once the checks pass. If something fails, fix it on `main` and cut a new version. Never move a tag that has been pushed; if the draft's notes are wrong, fix the changelog heading and tag a new version.

For the first public release, also check that the install and issue links work for a visitor, the images in the README load, and private vulnerability reporting is turned on for the repository.

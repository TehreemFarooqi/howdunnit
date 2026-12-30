#!/bin/bash
# Makes a throwaway code-signing certificate on a GitHub runner and trusts it there, so CI can pack and check a
# signed Mac app. It has no Apple team: pack with HOWDUNNIT_MAC_TEST_SIGNING=1 and CSC_NAME=<name>.
# Usage: scripts/ci-mac-test-certificate.sh <name>
set -euo pipefail
# It changes what the machine trusts, so it runs on a runner only.
[ "${GITHUB_ACTIONS:-}" = true ] || { echo 'this runs on a GitHub runner only' >&2; exit 1; }
name=$1
dir=$RUNNER_TEMP/certs
mkdir -p "$dir"
# For a key that lives as long as the runner.
pass=throwaway
keychain=$dir/test.keychain-db
if [ ! -f "$keychain" ]; then
  security create-keychain -p "$pass" "$keychain"
  security set-keychain-settings "$keychain"
  security unlock-keychain -p "$pass" "$keychain"
  # shellcheck disable=SC2046 # one argument a keychain
  security list-keychains -d user -s "$keychain" $(security list-keychains -d user | tr -d '"')
fi
cat > "$dir/$name.cnf" <<CNF
[req]
distinguished_name=dn
x509_extensions=v3
prompt=no
[dn]
CN=$name
[v3]
basicConstraints=critical,CA:false
keyUsage=critical,digitalSignature
extendedKeyUsage=critical,codeSigning
CNF
/usr/bin/openssl req -x509 -newkey rsa:2048 -nodes -days 2 -config "$dir/$name.cnf" \
  -keyout "$dir/$name.key" -out "$dir/$name.pem"
/usr/bin/openssl pkcs12 -export -inkey "$dir/$name.key" -in "$dir/$name.pem" -out "$dir/$name.p12" \
  -passout "pass:$pass" -name "$name"
security import "$dir/$name.p12" -k "$keychain" -P "$pass" -T /usr/bin/codesign
sudo security add-trusted-cert -d -r trustRoot -p codeSign -k /Library/Keychains/System.keychain "$dir/$name.pem"
security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$pass" "$keychain" >/dev/null
security find-identity -v -p codesigning

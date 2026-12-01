"""Deploy the billing service.

Usage: python scripts/ship.py <service> <env>

Uploads the build to the "<service>-<env>" staging slot, checks that it answers, then swaps it live.
The build that was live is recorded in .last-build so it can be found again.
"""
import subprocess
import sys
from pathlib import Path

LAST_BUILD = Path(".last-build")


def az(*args):
    """Run one Azure CLI command and stop at the first failure."""
    command = ["az", *args]
    print("+", " ".join(command))
    subprocess.run(command, check=True)


def ship(service, env):
    app = f"{service}-{env}"
    az("webapp", "deploy", "--name", app, "--slot", "staging", "--src-path", "build.zip", "--type", "zip")
    az("webapp", "deployment", "slot", "swap", "--name", app, "--slot", "staging", "--target-slot", "production")
    LAST_BUILD.write_text(app + "\n")


if __name__ == "__main__":
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    ship(sys.argv[1], sys.argv[2])

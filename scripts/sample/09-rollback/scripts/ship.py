"""Deploy the billing service, or roll it back.

Usage:
  python scripts/ship.py <service> <env>               ship the build in build.zip
  python scripts/ship.py <service> <env> --rollback    return to the previous build

Shipping uploads the build to the "<service>-<env>" staging slot and swaps it live. The swap puts the build that was live into the
staging slot, so rolling back is the same swap the other way round.
"""
import argparse
import subprocess
from pathlib import Path

LAST_BUILD = Path(".last-build")


def az(*args):
    """Run one Azure CLI command and stop at the first failure."""
    command = ["az", *args]
    print("+", " ".join(command))
    subprocess.run(command, check=True)


def swap(app):
    az("webapp", "deployment", "slot", "swap", "--name", app, "--slot", "staging", "--target-slot", "production")


def ship(service, env):
    app = f"{service}-{env}"
    az("webapp", "deploy", "--name", app, "--slot", "staging", "--src-path", "build.zip", "--type", "zip")
    swap(app)
    LAST_BUILD.write_text(app + "\n")


def rollback(service, env):
    """Swap the previous build, which is waiting in the staging slot, back to production."""
    swap(f"{service}-{env}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Deploy the billing service.")
    parser.add_argument("service")
    parser.add_argument("env")
    parser.add_argument("--rollback", action="store_true", help="return to the previous build instead of shipping")
    args = parser.parse_args()
    (rollback if args.rollback else ship)(args.service, args.env)

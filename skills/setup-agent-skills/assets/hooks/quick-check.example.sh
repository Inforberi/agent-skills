#!/bin/sh
set -eu

# Replace both targets with the project's reviewed formatter and fast lint commands.
make format
make lint

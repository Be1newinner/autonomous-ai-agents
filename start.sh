#!/bin/bash

cd "$(dirname "$(readlink -f "$0")")" || exit 1

export NVM_DIR="$HOME/.nvm"

if [ -s "$NVM_DIR/nvm.sh" ]; then
    source "$NVM_DIR/nvm.sh"
fi

/home/vijay/.nvm/versions/node/v26.13.1/bin/pnpm dev

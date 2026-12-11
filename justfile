# SPDX-FileCopyrightText: 2026 Meowdia Community
# SPDX-License-Identifier: MIT OR Apache-2.0

_default:
    just --list

build: clean
    tsc --project tsconfig.build.json

test:
    node --test "src/**/*.spec.ts"

lint:
    biome lint
    tsc --project tsconfig.json
    biome format

reuse:
    reuse lint

check: lint build test reuse

clean:
    rm -rf dist

fmt:
    biome format --write

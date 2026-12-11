# SPDX-FileCopyrightText: 2026 Meowdia Community
# SPDX-License-Identifier: MIT OR Apache-2.0

{
  description = "stray is an audio jitter buffer and playout engine for the web.";

  inputs = {
    flake-utils.url = "github:numtide/flake-utils";
    nixpkgs.url = "https://channels.nixos.org/nixos-26.05/nixexprs.tar.xz";
  };

  outputs =
    {
      self,
      flake-utils,
      nixpkgs,
    }:
    flake-utils.lib.eachDefaultSystem (
      system:
      let
        pkgs = import nixpkgs { inherit system; };

        package = pkgs.callPackage ./nix/package.nix { };
      in
      {
        checks = {
          inherit (package) fmt lint test;
        };

        apps = builtins.listToAttrs (
          map
            (
              name:
              let
                cmd = pkgs.writeShellScript "just-${name}" "${pkgs.just}/bin/just ${name}";
              in
              {
                inherit name;
                value = {
                  type = "app";
                  program = "${cmd}";
                  meta = {
                    description = "runs `just ${name}`";
                  };
                };
              }
            )
            [
              "build"
              "test"
              "lint"
              "check"
              "clean"
              "fmt"
            ]
        );

        packages = {
          ci_fmt = package.fmt;
          ci_lint = package.lint;
          ci_test = package.test;
          deps = package.nodeModules;
          default = package;
        };
      }
    );
}

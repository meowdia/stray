# SPDX-FileCopyrightText: 2026 Meowdia Community
# SPDX-License-Identifier: MIT OR Apache-2.0

{ pkgs, ... }:

{
	languages.javascript = {
		enable = true;
		package = pkgs.nodejs_24;
		npm.enable = true;
		npm.install.enable = true;
	};
	languages.typescript.enable = true;
	packages = with pkgs; [
		biome
		just
		reuse
	];
}

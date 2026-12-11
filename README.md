<!-- SPDX-FileCopyrightText: 2026 Meowdia Community -->
<!-- SPDX-License-Identifier: MIT OR Apache-2.0 -->

<br>
<h1 align="center">
  stray
</h1>
<h4 align="center">stray is an audio jitter buffer and playout engine for the web.</h4>
<p align="center">
    <img src="https://img.shields.io/badge/Meowdia-stray-gray.svg?longCache=true&colorB=brightgreen" />
    <a href="https://www.npmjs.com/package/@meowdia/stray"><img src="https://img.shields.io/npm/v/@meowdia/stray" /></a>
    <a href="https://discord.gg/vuVHmzEytt"><img src="https://img.shields.io/discord/1572686475009462433?logo=discord&logoColor=white&label=Meowdia&color=%235865F2" /></a>
    <img src="https://img.shields.io/github/actions/workflow/status/meowdia/stray/ci.yaml" />
</p>

Push packets as they arrive and pull audio when your output needs samples. stray adjusts the playout delay as network timing changes and conceals gaps when packets are lost.

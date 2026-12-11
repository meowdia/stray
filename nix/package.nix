# SPDX-FileCopyrightText: 2026 Meowdia Community
# SPDX-License-Identifier: MIT OR Apache-2.0

{
  lib,
  stdenvNoCC,
  nodejs_24,
  typescript,
  biome,
  fetchurl,
  importNpmLock,
}:
let
  manifest = lib.importJSON ../package.json;
  pname = lib.replaceStrings [ "@" "/" ] [ "" "-" ] manifest.name;
  inherit (manifest) version;

  timeStretchAudio = fetchurl {
    name = "testfile32kHz.pcm";
    # https://webrtc.googlesource.com/src/+/6cf6bcb585b31414aac02377df2bc8fec770d0e8/resources/audio_coding/testfile32kHz.pcm.sha1
    url = "https://storage.googleapis.com/chromium-webrtc-resources/7e391aede4d688dea3d4f07651672e961ceec466";
    hash = "sha256-b0BhwX2QN9KEy16uyWl9L7KM4Xllj8MqwZv+yiVIn4s=";
  };

  nodeModules = importNpmLock.buildNodeModules {
    package = manifest;
    packageLock = lib.importJSON ../package-lock.json;
    nodejs = nodejs_24;
  };

  src = lib.fileset.toSource {
    root = ../.;
    fileset = lib.fileset.unions [
      ../src
      ../LICENSES
      ../README.md
      ../.editorconfig
      ../biome.jsonc
      ../package.json
      ../package-lock.json
      ../tsconfig.json
      ../tsconfig.build.json
    ];
  };

  nativeBuildInputs = [
    nodejs_24
    importNpmLock.linkNodeModulesHook
  ];

  mkCheck =
    name: script:
    stdenvNoCC.mkDerivation {
      pname = "${pname}-${name}";
      inherit version src;
      npmDeps = nodeModules;
      nativeBuildInputs = nativeBuildInputs ++ [
        typescript
        biome
      ];

      buildPhase = ''
        runHook preBuild
        ${script}
        runHook postBuild
      '';

      installPhase = ''
        touch "$out"
      '';

      dontFixup = true;
    };
in
stdenvNoCC.mkDerivation {
  inherit pname version src;
  npmDeps = nodeModules;
  nativeBuildInputs = nativeBuildInputs ++ [ typescript ];

  buildPhase = ''
    runHook preBuild
    tsc --project tsconfig.build.json
    runHook postBuild
  '';

  installPhase = ''
    runHook preInstall
    mkdir -p "$out"
    HOME=$TMPDIR npm pack --ignore-scripts --pack-destination "$out"
    cp -r dist "$out/dist"
    runHook postInstall
  '';

  dontFixup = true;

  passthru = {
    inherit nodeModules;

    fmt = mkCheck "fmt" ''
      biome format
    '';

    lint = mkCheck "lint" ''
      biome lint
      tsc --project tsconfig.json
    '';

    test = mkCheck "test" ''
      export WEBRTC_RESOURCES="$TMPDIR/webrtc-resources"
      install -Dm444 ${timeStretchAudio} "$WEBRTC_RESOURCES/audio_coding/testfile32kHz.pcm"
      node --test "src/**/*.spec.ts"
    '';
  };
}

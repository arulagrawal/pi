{
  description = "Arul's Pi coding agent: extensions, agent profiles, and a pinned Pi runtime";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";

  outputs =
    { self, nixpkgs }:
    let
      inherit (nixpkgs) lib;

      systems = [
        "x86_64-linux"
        "aarch64-linux"
        "aarch64-darwin"
      ];

      forAllSystems =
        f: lib.genAttrs systems (system: f system nixpkgs.legacyPackages.${system});

      manifest = lib.importJSON ./package.json;
      lock = lib.importJSON ./package-lock.json;
      piVersion = lock.packages."node_modules/@earendil-works/pi-coding-agent".version;

      # Sources of the config package. Tests are left out of the shipped copy.
      runtimeSource = lib.fileset.toSource {
        root = ./.;
        fileset = lib.fileset.difference
          (lib.fileset.unions ([ ./package.json ] ++ map (name: ./. + "/${name}") manifest.files))
          (lib.fileset.fileFilter (file: lib.hasSuffix ".test.ts" file.name || lib.hasSuffix ".test.mjs" file.name) ./.);
      };

      testSource = lib.fileset.toSource {
        root = ./.;
        fileset = lib.fileset.unions [
          ./package.json
          ./tsconfig.json
          ./bin
          ./config
          ./extensions
          ./lib
          ./patches
          ./scripts
          ./test
        ];
      };

      # Pi native prebuilds live under pi-tui/native/<os>/prebuilds/<os>-<arch>.
      nativeSubdir = {
        "x86_64-linux" = "linux/prebuilds/linux-x64";
        "aarch64-linux" = "linux/prebuilds/linux-arm64";
        "aarch64-darwin" = "darwin/prebuilds/darwin-arm64";
      };
    in
    {
      packages = forAllSystems (
        system: pkgs:
        let
          nodejs = pkgs.nodejs_24;

          # Every npm dependency from package-lock.json: Pi itself and the bundled Pi packages.
          # importNpmLock fetches each tarball by the integrity hash in the lockfile,
          # so no separate hash needs updating when dependencies change.
          nodeModules = pkgs.buildNpmPackage {
            pname = "arul-pi-node-modules";
            version = piVersion;
            src = lib.fileset.toSource {
              root = ./.;
              fileset = lib.fileset.unions [
                ./package.json
                ./package-lock.json
              ];
            };
            inherit nodejs;
            npmDeps = pkgs.importNpmLock { npmRoot = ./.; };
            npmConfigHook = pkgs.importNpmLock.npmConfigHook;
            npmFlags = [ "--ignore-scripts" ];
            dontNpmBuild = true;
            dontStrip = true;

            nativeBuildInputs = lib.optionals pkgs.stdenv.hostPlatform.isLinux [ pkgs.autoPatchelfHook ];
            buildInputs = lib.optionals pkgs.stdenv.hostPlatform.isLinux [ pkgs.libxcb ];

            installPhase = ''
              runHook preInstall
              mkdir -p "$out/lib"
              cp -r node_modules "$out/lib/node_modules"
              modules="$out/lib/node_modules"

              # The type checker is only needed in the dev shell.
              rm -rf "$modules/typescript" "$modules/@typescript" "$modules/.bin/tsc" "$modules/.bin/tsserver"

              # Keep only the native prebuilds for this platform so autoPatchelfHook sees host binaries only.
              native="$modules/@earendil-works/pi-tui/native"
              keep="${nativeSubdir.${system}}"
              for os in darwin linux win32; do
                [ -d "$native/$os" ] || continue
                if [ "$os" = "''${keep%%/*}" ]; then
                  for arch in "$native/$os/prebuilds/"*; do
                    [ "$(basename "$arch")" = "$(basename "$keep")" ] || rm -rf "$arch"
                  done
                else
                  rm -rf "$native/$os"
                fi
              done

              ${lib.getExe nodejs} ${./patches}/install.mjs "$modules"
              (cd "$out/lib"; ${lib.getExe nodejs} --test ${./patches/agent-widget.test.mjs})
              runHook postInstall
            '';
          };

          npmReference = nodeModules.overrideAttrs {
            pname = "arul-pi-npm-reference";
            dontFixup = true;
            installPhase = ''
              cp -r ${./patches} patches
              npm run postinstall
              mkdir -p "$out"
              mv node_modules "$out/node_modules"
            '';
          };

          # The config package: this repository plus the node_modules tree it was locked against.
          # The `pi` launcher hydrates ~/.pi/agent from it and runs the bundled Pi.
          pi = pkgs.stdenvNoCC.mkDerivation {
            pname = "pi";
            version = piVersion;
            src = runtimeSource;

            nativeBuildInputs = [ pkgs.makeWrapper ];
            buildInputs = [ nodejs ];
            dontBuild = true;

            installPhase = ''
              runHook preInstall
              mkdir -p "$out"
              cp -r . "$out/"
              ln -s ${nodeModules}/lib/node_modules "$out/node_modules"
              runHook postInstall
            '';

            postFixup = ''
              wrapProgram "$out/bin/pi" --suffix PATH : ${
                lib.makeBinPath [
                  nodejs
                  pkgs.git
                  pkgs.ripgrep
                  pkgs.fd
                  pkgs.coreutils
                ]
              }
            '';

            doInstallCheck = true;
            installCheckPhase = ''
              runHook preInstallCheck
              ${lib.getExe nodejs} ${./scripts/check-install-parity.mjs} ${./package-lock.json} ${./.} ${npmReference}/node_modules "$out"
              test "$("$out/bin/pi" --version)" = ${lib.escapeShellArg piVersion}
              runHook postInstallCheck
            '';

            passthru = { inherit nodeModules; };

            meta = {
              description = "Pi coding agent with this repository's extensions and defaults";
              mainProgram = "pi";
              platforms = systems;
            };
          };
        in
        {
          default = pi;
          inherit pi;
          node-modules = nodeModules;
        }
      );

      apps = forAllSystems (
        system: _: {
          default = {
            type = "app";
            program = lib.getExe self.packages.${system}.default;
            meta = self.packages.${system}.default.meta;
          };
        }
      );

      checks = forAllSystems (
        system: pkgs: {
          install-parity = self.packages.${system}.pi;
          unit-tests = pkgs.runCommand "arul-pi-unit-tests" { nativeBuildInputs = [ pkgs.nodejs_24 pkgs.git ]; } ''
            cp -r ${testSource} work
            chmod -R u+w work
            ln -s ${self.packages.${system}.node-modules}/lib/node_modules work/node_modules
            cd work
            HOME="$TMPDIR" npm test
            touch "$out"
          '';
        }
      );

      devShells = forAllSystems (
        _: pkgs: {
          default = pkgs.mkShell {
            packages = [
              pkgs.nodejs_24
              pkgs.git
              pkgs.ripgrep
              pkgs.fd
            ];
          };
        }
      );
    };
}

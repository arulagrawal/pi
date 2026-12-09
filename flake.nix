{
  description = "Custom Pi coding agent configuration and bundled runtime";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
  };

  outputs =
    { self, nixpkgs }:
    let
      systems = [
        "x86_64-linux"
        "aarch64-linux"
        "aarch64-darwin"
      ];

      forAllSystems =
        f:
        nixpkgs.lib.genAttrs systems (
          system:
          f {
            inherit system;
            pkgs = import nixpkgs { inherit system; };
          }
        );
    in
    {
      packages = forAllSystems (
        { pkgs, system }:
        let
          inherit (pkgs) lib;
          nodejs = pkgs.nodejs_24;

          configSrc = lib.fileset.toSource {
            root = ./.;
            fileset = lib.fileset.unions [
              ./package.json
              ./config
              ./extensions
              ./src
              ./scripts/nix-hydrate.ts
              ./nix/package.json
            ];
          };

          configPkg = pkgs.stdenvNoCC.mkDerivation {
            pname = "arul-pi-config";
            version = "1.0.0";
            src = configSrc;

            dontBuild = true;
            installPhase = ''
              runHook preInstall
              mkdir -p "$out"
              cp -r . "$out/"
              runHook postInstall
            '';
          };

          piTuiNativeSubdir =
            {
              "x86_64-linux" = "linux/prebuilds/linux-x64";
              "aarch64-linux" = "linux/prebuilds/linux-arm64";
              "aarch64-darwin" = "darwin/prebuilds/darwin-arm64";
            }
            .${system};

          piCpa = builtins.fetchGit {
            url = "https://github.com/arulagrawal/pi-cpa.git";
            ref = "main";
            rev = "e3ae11955386488d4661c197bffbeaed2f0ff6e6";
          };

          runtimePkg = pkgs.buildNpmPackage {
            pname = "arul-pi-runtime";
            version = "1.8.0";
            src = ./nix;
            inherit nodejs;

            npmDepsHash = "sha256-cna+uX2BnwV8DBEqvfb1Ndk0cZnjOoJ6RcbwVCoh5sA=";
            dontNpmBuild = true;
            dontStrip = true;
            npmFlags = [ "--ignore-scripts" ];

            nativeBuildInputs = lib.optionals pkgs.stdenv.hostPlatform.isLinux [
              pkgs.autoPatchelfHook
            ];

            buildInputs = lib.optionals pkgs.stdenv.hostPlatform.isLinux [
              pkgs.libxcb
            ];

            installPhase = ''
              runHook preInstall
              mkdir -p "$out/lib"
              cp -r node_modules "$out/lib/node_modules"

              # pi-cpa has no runtime dependencies, so its source is the package.
              cp -r ${piCpa} "$out/lib/node_modules/pi-cpa"
              chmod -R u+w "$out/lib/node_modules/pi-cpa"
              rm -rf "$out/lib/node_modules/pi-cpa/.git"

              # Prune foreign-platform native prebuilds so autoPatchelfHook only inspects host binaries.
              piTuiNative="$out/lib/node_modules/@earendil-works/pi-tui/native"
              if [ -d "$piTuiNative" ]; then
                for osDir in darwin linux win32; do
                  if [ -d "$piTuiNative/$osDir" ]; then
                    case "${piTuiNativeSubdir}" in
                      "$osDir/"*)
                        keepArch="$(basename "${piTuiNativeSubdir}")"
                        for archDir in "$piTuiNative/$osDir/prebuilds/"*; do
                          if [ -d "$archDir" ] && [ "$(basename "$archDir")" != "$keepArch" ]; then
                            rm -rf "$archDir"
                          fi
                        done
                        ;;
                      *)
                        rm -rf "$piTuiNative/$osDir"
                        ;;
                    esac
                  fi
                done
              fi

              ${lib.getExe nodejs} ${./scripts/patch-runtime.mjs} "$out/lib/node_modules/@earendil-works/pi-coding-agent"
              runHook postInstall
            '';
          };

          piWrapped = pkgs.stdenvNoCC.mkDerivation {
            pname = "pi";
            version = "1.8.0";
            dontUnpack = true;
            dontBuild = true;

            nativeBuildInputs = [ pkgs.bash ];

            installPhase = ''
              runHook preInstall
              mkdir -p "$out/bin" "$out/libexec/pi"
              install -m755 ${./scripts/agy-bypass-permissions.sh} "$out/libexec/pi/agy"
              patchShebangs --host "$out/libexec/pi/agy"
              cat > "$out/bin/pi-agy-review" <<'EOF'
              #!${pkgs.runtimeShell}
              exec ${lib.getExe nodejs} ${./scripts/agy-review.mjs} "$@"
              EOF
              chmod +x "$out/bin/pi-agy-review"
              cat > "$out/bin/pi" <<'EOF'
              #!${pkgs.runtimeShell}
              set -euo pipefail

              export PATH="@out@/libexec/pi:@out@/bin''${PATH:+:$PATH}:@fallbackPath@"

              "@node@" "@configPkg@/scripts/nix-hydrate.ts" \
                --store-package-dir "@configPkg@" \
                --store-node-modules-dir "@runtimePkg@/lib/node_modules" \
                --runtime-manifest "@configPkg@/nix/package.json" \
                -- "$@"

              exec "@node@" "@runtimePkg@/lib/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js" "$@"
              EOF
              substituteInPlace "$out/bin/pi" \
                --replace-fail "@out@" "$out" \
                --replace-fail "@fallbackPath@" "${lib.makeBinPath [ nodejs pkgs.git pkgs.ripgrep pkgs.fd pkgs.coreutils ]}" \
                --replace-fail "@node@" "${nodejs}/bin/node" \
                --replace-fail "@configPkg@" "${configPkg}" \
                --replace-fail "@runtimePkg@" "${runtimePkg}"
              chmod +x "$out/bin/pi"
              runHook postInstall
            '';

            meta = {
              description = "Custom Pi coding agent with ToS-safe multi-provider routing and extensions";
              mainProgram = "pi";
              platforms = systems;
            };
          };
        in
        {
          default = piWrapped;
          pi = piWrapped;
          runtime = runtimePkg;
          config = configPkg;
        }
      );

      apps = forAllSystems (
        { system, ... }:
        {
          default = {
            type = "app";
            program = "${self.packages.${system}.default}/bin/pi";
            meta = self.packages.${system}.default.meta;
          };
        }
      );

      checks = forAllSystems (
        { pkgs, system }:
        let
          nodejs = pkgs.nodejs_24;
          runtimePkg = self.packages.${system}.runtime;
          testSrc = lib.fileset.toSource {
            root = ./.;
            fileset = lib.fileset.unions [
              ./package.json
              ./config
              ./extensions
              ./src
              ./scripts
              ./test
              ./nix/package.json
            ];
          };
          inherit (pkgs) lib;
        in
        {
          unit-tests = pkgs.runCommand "arul-pi-config-unit-tests" { } ''
            cp -r "${testSrc}" work
            chmod -R u+w work
            ln -s "${runtimePkg}/lib/node_modules" work/node_modules
            cd work
            HOME="$TMPDIR" \
            PI_CODING_AGENT_PACKAGE="${runtimePkg}/lib/node_modules/@earendil-works/pi-coding-agent" \
            PI_TEST_NIX_CONFIG="${self.packages.${system}.config}" \
            PI_TEST_NIX_AGY="${self.packages.${system}.pi}/libexec/pi/agy" \
            PI_TEST_NIX_AGY_REVIEW="${self.packages.${system}.pi}/bin/pi-agy-review" \
            "${nodejs}/bin/node" --test test/*.test.ts
            touch "$out"
          '';
        }
      );

      devShells = forAllSystems (
        { pkgs, system }:
        {
          default = pkgs.mkShell {
            packages = [
              pkgs.nodejs_24
              pkgs.git
              pkgs.ripgrep
              pkgs.fd
              self.packages.${system}.default
            ];
          };
        }
      );
    };
}

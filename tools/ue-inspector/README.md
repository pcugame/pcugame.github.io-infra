# UE metadata inspector (certification incomplete)

The GAME worker invokes this fixed local .NET process after source identity and
common ZIP validation. It uses CUE4Parse revision
`605672df7a993a90094bad92d30c388d87ae6c1a`, stored under `.vendor/` in this repository. The inspector and parser use locked NuGet dependencies. Apache-2.0 LICENSE and upstream NOTICE accompany the image.

All supported Unreal layouts require operator review. Approval applies to the
same source and generation. Confirmed damage prevents acceptance even after
an operator approves the source.

| Format | Implemented checks | Remaining certification |
| --- | --- | --- |
| Standard Pak 1–11, non-frozen | Footer recognized by parser; primary SHA-1; v10–11 path/directory SHA-1; virtual mount; entry/header/compression-block ranges | Cooked payload summaries, codecs, payload hashes and executable/project binding |
| Standard IoStore TOC 1–5 | Header/table budgets; required UCAS partitions; chunk/block/method/partition references; directory paths | Container/package metadata connection, chunk integrity and executable/project binding |
| Versioned UE4 loose package, legacy -7 | Summary/export range implementation present but disabled by an empty certified-version registry | Actual loose export fixture, bulk-data declarations/ranges and executable/project binding |

Encrypted, custom, unversioned and unsupported layouts remain REVIEW. Generic
parser exceptions remain inconclusive. Confirmed range,
index-hash, unsafe virtual path and required partition failures are REJECT.
The parser does not decode game objects or initialize/download codecs. Uploaded
binaries, DLLs, scripts and codecs are never executed or loaded. CUE4Parse's
explicit UE4.26/UE5.0 standard container interpretations are used only for
structural facts, never as inferred engine versions for automatic acceptance.

## Protocol and limits

The sole argument is an absolute request JSON path. Version 1 input contains
`analysisBytes` and `files: [{path, localPath, bytes}]`. The original ZIP namespace
is data, while local paths are worker-generated opaque numbered files. Output is
one JSON object with `version`, `inspector`, `parserRevision`, and one fact per
Pak/UTOC/package: `{path, format, status, evidence, reasons}`. Status is deliberately
limited to `review | reject`. CLI logs are never searched to decide an outcome.
The TypeScript adapter checks revision, field limits and exact file inventory.
Nonzero exit, unavailable executable and invalid output use infrastructure retry.

The worker reserves source ZIP plus all selected copies and 1 MiB protocol space
before materializing, and checks filesystem free space. It streams each selected
entry once without using repeated ZIP range reads. Materialization shares the
lease cancellation signal. Its private directory is removed after success,
failure or cancellation. The existing stale workspace cleanup covers crashes.
Execution has a 60-second deadline, a combined 1 MiB stdout/stderr limit, and
process-group termination. Managed GC heap is limited to 256 MiB in runtimeconfig;
remaining common semantic budget (at most 32 MiB) is passed to the parser.

## Reproduction

From the repository root, with Python 3.12+, .NET SDK 10.0.401 and Linux x64, build in a scratch directory to keep the source tree clean.

```sh
work=$(mktemp -d)
cp -R tools/ue-inspector/.vendor tools/ue-inspector/*.cs tools/ue-inspector/UeInspector.csproj tools/ue-inspector/packages.lock.json "$work/"
dotnet restore "$work/UeInspector.csproj" --locked-mode -p:RestorePackagesWithLockFile=true -p:CUE4PARSE_SKIP_NATIVE=true
dotnet publish "$work/UeInspector.csproj" --no-restore -c Release -r linux-x64 --self-contained true -p:CUE4PARSE_SKIP_NATIVE=true -o "$work/publish"
python3 tools/ue-inspector/test.py "$work/publish/UeInspector"
UE_7ZZ=/absolute/path/to/7zz python3 scripts/build-fixtures/unreal.py
python3 tools/ue-inspector/test.py "$work/publish/UeInspector" /tmp/pcu-ue-exports/tanks-linux
UE_INSPECTOR_PATH="$work/publish/UeInspector" node --import tsx scripts/build-fixtures/unreal-check.mts tanks-linux tanks-windows shooter-windows
```

`unreal.json` pins original URLs, release, engine provenance, sizes and hashes.
7z is converted to ZIP only in fixture preparation. Fixtures and third-party
binaries are not committed or redistributed. Their upstream licenses apply.
The synthetic CLI checks test damage classification.
Loose summary parsing stays disabled until an actual export certifies its version.
Use these commands to check the final API image without a database.

```sh
docker build -f apps/api/Dockerfile -t pcu-api:ue-local .
docker run --rm -i --pull=never --network none --read-only \
  --tmpfs /tmp:rw,noexec,nosuid,nodev,size=64m \
  --entrypoint node pcu-api:ue-local --input-type=module < tools/ue-inspector/image-smoke.mjs
```

This checks the packaged inspector through the image's compiled common runner,
its managed heap configuration, its default UID and a real hash rejection.
The API release workflow runs it on the runner's architecture against the
verified image digest before publishing the release manifest. Repeat this check
on each additional target architecture before deployment.

The real-export script runs the GAME validation worker with a local source and
stub repository. It checks the inspector, REVIEW dispatch and workspace cleanup.

## Verified scope

On 2026-12-31 the local worker held all three pinned exports for review.
TanksUnreal 2.0 on Linux and Windows included Pak v11 and IoStore v5.
ShooterGame benchmark-v1.3 on Windows produced `ue-encrypted-index`.
The CLI passed eight synthetic protocol and metadata checks. With the Linux
TanksUnreal sample, it rejected a changed index hash, an out-of-range index
and a missing UCAS partition. No game binaries were launched. The final
container still needs its release check.

A real loose export is still needed. Automatic acceptance would require verified
payload integrity and executable-to-project binding for each supported format.
HTML5 and Pixel Streaming are outside this inspector's scope.

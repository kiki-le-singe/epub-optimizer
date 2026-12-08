# Security policy

## Supported versions

Security fixes are released as a new version of the latest release line. They are
published to npm (`epub-optimizer`) and as Docker images on GHCR
(`ghcr.io/kiki-le-singe/epub-optimizer`) and Docker Hub. Older versions are not
patched: update to the latest release.

The Docker image is scanned every week. When a fix becomes available for its
operating system packages, Java runtime or Node.js, a patch release rebuilds it.

## Reporting a vulnerability

Please do not open a public issue for a security problem. Report it privately
through GitHub instead:
[Report a vulnerability](https://github.com/kiki-le-singe/epub-optimizer/security/advisories/new).

Useful details:

- the epub-optimizer version and how it is installed (npm, Docker, from source);
- the command, preset and options used, or the local interface action;
- the steps to reproduce and the observed impact.

If a file is needed to reproduce the problem, build a minimal EPUB that contains
only what triggers it. Do not send a book you do not have the right to share.

The project is maintained on a best-effort basis. Reports are answered through
the private advisory, and a fix is published with a security advisory once a
release is available.

## Scope

epub-optimizer processes EPUB files that may come from untrusted sources. Examples
of relevant issues:

- writing or reading files outside the intended directories while extracting or
  rebuilding an archive (path traversal, symbolic links);
- excessive resource use from a crafted archive or document;
- an input that changes or removes book content without being reported;
- an output file replaced even though validation failed;
- the local interface (`epub-optimizer-ui`) exposing files or actions beyond the
  EPUB being processed;
- a vulnerable dependency or package shipped in the npm package or the Docker
  image.

Vulnerabilities in development-only tooling, which is not part of the npm
package or the Docker image, can be reported as regular issues.

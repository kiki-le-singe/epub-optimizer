#!/bin/sh
# The command line of EPUB Optimizer, run with the Node.js, Java and EPUBCheck of the application.
# Usually started through a link in /usr/local/bin.
contents=$(cd "$(dirname "$(readlink -f "$0")")/../.." && pwd) || exit 1
resources=$contents/Resources

for argument; do
  if [ "$argument" = --install-epubcheck ]; then
    echo "The application already contains EPUBCheck and Java: there is nothing to install."
    exit 0
  fi
done

# The Java of this computer can be too old for EPUBCheck.
export JAVA_HOME="$resources/java"
export PATH="$JAVA_HOME/bin:$PATH"
export EPUBCHECK_PATH="${EPUBCHECK_PATH:-$resources/epubcheck/epubcheck.jar}"
export ELECTRON_RUN_AS_NODE=1
exec "$contents/MacOS/EPUB Optimizer" "$resources/app/dist/src/pipeline.js" "$@"

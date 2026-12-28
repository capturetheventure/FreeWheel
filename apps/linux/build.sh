#!/bin/bash
# Builds FreeWheel-VERSION-x86_64.AppImage into build/linux-app/out. Needs Linux, uv, and
# the page in web/dist; see .github/workflows/linux-app.yml, which does all of it.
#
# There is no freezing: the app is a complete Python that doesn't care where it lies
# (python-build-standalone), with the packages of uv.lock installed into it.
set -euo pipefail
cd "$(dirname "$0")/../.."

work=$PWD/build/linux-app
tools=$work/tools app=$work/FreeWheel.AppDir out=$work/out
rm -rf "$app" "$out" "$work/full" "$work/sources"
mkdir -p "$tools" "$app" "$out" "$work/full"
version=$(uv version --short)
[ -f web/dist/index.html ] || { echo "Build the page first: npm --prefix web run build"; exit 1; }

while read -r sum name url; do
  [ -f "$tools/$name" ] || curl -sSfL --retry 3 -o "$tools/$name" "$url"
  echo "$sum  $tools/$name" | sha256sum -c --quiet -
done < apps/linux/tools.txt

# --- Python, without what a server never uses -------------------------------------------
tar -xzf "$tools/python.tar.gz" -C "$app"
python=$app/python
lib=$(echo "$python"/lib/python3.*)
short=${lib##*/python}
rm -rf "$python"/{include,share} "$python"/lib/{pkgconfig,tcl*,tk*,itcl*,thread*,libtcl*,libtk*} \
  "$lib"/{test,idlelib,tkinter,turtledemo,turtle.py,ensurepip,config-*} \
  "$lib"/site-packages/{pip,pip-*} "$lib"/lib-dynload/{_tkinter,_dbm,_test,_xx,xx}*
find "$python/bin" -mindepth 1 ! -name "python$short" -delete
# Only for programs that have Python inside; ours is in the executable itself.
if ! readelf -d "$python/bin/python$short" | grep -q 'NEEDED.*libpython'; then
  rm -f "$python"/lib/libpython*
fi
# This name shows up in the list of running programs.
ln -s "python$short" "$python/bin/freewheel"

# --- The packages of uv.lock, and FreeWheel ----------------------------------------------
uv export --quiet --locked --no-dev --no-emit-project --format requirements.txt \
  -o "$work/requirements.txt"
into=(uv pip install --quiet --python "$python/bin/python$short" --break-system-packages)
# Those for old systems, not the ones that suit the computer that builds.
"${into[@]}" --require-hashes --only-binary :all: --python-platform x86_64-manylinux2014 -r "$work/requirements.txt"
uv build --quiet --wheel --require-hashes --build-constraints apps/build-requirements.txt \
  -o "$work/wheel"
"${into[@]}" --no-deps "$work/wheel/freewheel-$version-py3-none-any.whl"
rm -f "$python"/bin/{sensors,freewheel-bridge,websockets}
# uv has just put its own `freewheel` there, for a terminal.
ln -sf "python$short" "$python/bin/freewheel"

page=$python/share/freewheel/page
mkdir -p "$page"
cp -R web/dist/. "$page"

# --- Licences ---------------------------------------------------------------------------
tar --zstd -xf "$tools/python-full.tar.zst" -C "$work/full" python/PYTHON.json python/licenses
own=apps/linux/runtime-licences
"$python/bin/python$short" -I apps/python_licences.py --check "$tools/python-source.tar.xz"
"$python/bin/python$short" -I apps/notices.py \
  --python-build "$work/full/python" --installed "$python" --page web/dist/THIRD_PARTY_NOTICES.txt \
  --also "AppImage runtime 20251108" MIT $own/runtime.txt \
  --also "libfuse 3.15.0, in the runtime" LGPL-2.1-only $own/libfuse.txt \
  --also "squashfuse 0.5.2, in the runtime" BSD-2-Clause $own/squashfuse.txt \
  --also "Zstandard, in the runtime" BSD-3-Clause $own/zstd.txt \
  --also "zlib, in the runtime" Zlib $own/zlib.txt \
  --also "mimalloc, in the runtime" MIT $own/mimalloc.txt \
  --also "musl, in the runtime" MIT $own/musl.txt \
  --source "
The runtime is the small program at the start of the file that opens the rest of it. It
is not linked with FreeWheel. Its source code and that of libfuse are in the file
FreeWheel-$version-linux-runtime-source.tar.gz beside this app, with the scripts that
build it, and at https://github.com/AppImage/type2-runtime/tree/20251108
" "$app/THIRD_PARTY_NOTICES.txt" | tee "$work/licences.txt"
cp LICENSE "$app/LICENSE.txt"
# Can be read at http://127.0.0.1:8765/THIRD_PARTY_NOTICES.txt without unpacking the app.
cp "$app/THIRD_PARTY_NOTICES.txt" "$page/THIRD_PARTY_NOTICES.txt"

mkdir -p "$work/sources"
git init -q "$work/sources/type2-runtime"
git -C "$work/sources/type2-runtime" fetch -q --depth 1 \
  https://github.com/AppImage/type2-runtime dd6cebedcbddde9c82f89b011e8e1d40b6e43868
git -C "$work/sources/type2-runtime" checkout -q FETCH_HEAD
rm -rf "$work/sources/type2-runtime/.git"
cp "$tools"/{fuse-3.15.0.tar.xz,squashfuse-0.5.2.tar.gz} "$work/sources"
tar -czf "$out/FreeWheel-$version-linux-runtime-source.tar.gz" -C "$work/sources" .

# --- The file ---------------------------------------------------------------------------
# It is read-only when it runs, so Python couldn't keep what it compiles.
find "$python" -name __pycache__ -prune -exec rm -rf {} +
"$python/bin/python$short" -I -m compileall -q -j 0 --invalidation-mode unchecked-hash "$lib"
install -m 755 apps/linux/AppRun "$app/AppRun"
cp apps/linux/freewheel.desktop "$app"
icons=$app/usr/share/icons/hicolor
mkdir -p "$icons"/{256x256,scalable}/apps
"$python/bin/python$short" -I apps/icon.py svg "$icons/scalable/apps/freewheel.svg"
"$python/bin/python$short" -I apps/icon.py png "$icons/256x256/apps/freewheel.png" 256
cp "$icons/256x256/apps/freewheel.png" "$python/share/freewheel/icon.png"  # for its window
cp "$icons/256x256/apps/freewheel.png" "$app/freewheel.png"
cp "$icons/256x256/apps/freewheel.png" "$app/.DirIcon"

chmod +x "$tools/appimagetool"
file=FreeWheel-$version-x86_64.AppImage
ARCH=x86_64 APPIMAGE_EXTRACT_AND_RUN=1 "$tools/appimagetool" --no-appstream \
  --runtime-file "$tools/runtime-x86_64" --comp zstd \
  --mksquashfs-opt -Xcompression-level --mksquashfs-opt 19 "$app" "$out/$file"
(cd "$out" && sha256sum "$file" > "$file.sha256")
du -sh "$app" "$python"/lib "$lib"/site-packages/* "$page" | sort -h | tail -15
ls -l "$out"

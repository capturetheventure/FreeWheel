#!/bin/bash
# Builds FreeWheel-VERSION-macos-arm64.dmg into build/macos-app/out. Needs a Mac with Apple
# silicon, Xcode or its command line tools, uv, and the page in web/dist; see
# .github/workflows/macos-app.yml, which does all of it.
#
# As on Linux nothing is frozen: a complete Python with the packages of uv.lock, inside a
# small app of macOS's own kind (App.swift).
set -euo pipefail
cd "$(dirname "$0")/../.."
# macOS's own tools, not others of the same name from elsewhere.
PATH=/usr/bin:/bin:/usr/sbin:/sbin:$PATH

# The oldest macOS that every part of it was made for. The build stops if one asks for more.
oldest=11.0

work=$PWD/build/macos-app
tools=$work/tools out=$work/out disk=$work/disk
app=$disk/FreeWheel.app
rm -rf "$disk" "$out" "$work/full" "$work/icon.iconset"
mkdir -p "$tools" "$app/Contents"/{MacOS,Resources} "$out" "$work"/{full,icon.iconset}
version=$(uv version --short)
[ -f web/dist/index.html ] || { echo "Build the page first: npm --prefix web run build"; exit 1; }

while read -r sum name url; do
  { [ -f "$tools/$name" ] || curl -sSfL --retry 3 -o "$tools/$name" "$url"
    echo "$sum  $tools/$name" | shasum -a 256 -c - > /dev/null; } &
  loading+=($!)
done < apps/macos/tools.txt
for each in "${loading[@]}"; do wait "$each"; done

# --- Python, without what a server never uses -------------------------------------------
tar -xzf "$tools/python.tar.gz" -C "$app/Contents/Resources"
python=$app/Contents/Resources/python
lib=$(echo "$python"/lib/python3.*)
short=${lib##*/python}
rm -rf "$python"/{include,share} "$python"/lib/{pkgconfig,tcl*,tk*,itcl*,thread*,libtcl*,libtk*} \
  "$lib"/{test,idlelib,tkinter,turtledemo,turtle.py,ensurepip,config-*} \
  "$lib"/site-packages/{pip,pip-*} "$lib"/lib-dynload/{_tkinter,_dbm,_test,_xx,xx}*
find "$python/bin" -mindepth 1 ! -name "python$short" -delete
# Only for programs that have Python inside; ours is in the executable itself.
if [[ $(otool -L "$python/bin/python$short") != *libpython* ]]; then
  rm -f "$python"/lib/libpython*
fi

# Takes a while, so it goes on beside the rest. Apple's grid leaves a tenth empty at each side.
"$python/bin/python$short" -IB apps/icon.py png "$work/icon.png" 1024 0.0977 &
drawing=$!

# --- The packages of uv.lock, and FreeWheel ----------------------------------------------
uv export --quiet --locked --no-dev --no-emit-project --format requirements.txt \
  -o "$work/requirements.txt"
into=(uv pip install --quiet --python "$python/bin/python$short" --break-system-packages
  --link-mode copy)
# Those for old systems, not the ones that suit the computer that builds.
MACOSX_DEPLOYMENT_TARGET=$oldest "${into[@]}" --require-hashes --only-binary :all: \
  --python-platform aarch64-apple-darwin -r "$work/requirements.txt"
uv build --quiet --wheel --require-hashes --build-constraints apps/build-requirements.txt \
  -o "$work/wheel"
"${into[@]}" --no-deps "$work/wheel/freewheel-$version-py3-none-any.whl"
# Where on this computer it came from is nobody's business.
rm -f "$lib"/site-packages/freewheel-*.dist-info/{direct_url,uv_cache}.json
find "$python/bin" -mindepth 1 ! -name "python$short" -delete
# This name shows up in the list of running programs.
ln -s "python$short" "$python/bin/freewheel"

page=$python/share/freewheel/page
mkdir -p "$page"
cp -R web/dist/. "$page"

# --- Licences ---------------------------------------------------------------------------
tar -xf "$tools/python-full.tar.zst" -C "$work/full" python/PYTHON.json python/licenses
"$python/bin/python$short" -IB apps/python_licences.py --check "$tools/python-source.tar.xz"
"$python/bin/python$short" -IB apps/notices.py \
  --python-build "$work/full/python" --installed "$python" --page web/dist/THIRD_PARTY_NOTICES.txt \
  "$app/Contents/Resources/THIRD_PARTY_NOTICES.txt" | tee "$work/licences.txt"
cp LICENSE "$app/Contents/Resources/LICENSE.txt"
# Can be read at http://127.0.0.1:8765/THIRD_PARTY_NOTICES.txt, which is easier to find.
cp "$app/Contents/Resources/THIRD_PARTY_NOTICES.txt" "$page/THIRD_PARTY_NOTICES.txt"

# --- The app around it ------------------------------------------------------------------
swiftc -O -swift-version 5 -target "arm64-apple-macos$oldest" \
  -file-prefix-map "$PWD=." -o "$app/Contents/MacOS/FreeWheel" apps/macos/{App,main}.swift
sed -e "s/VERSION/$version/" -e "s/OLDEST/$oldest/" apps/macos/Info.plist > "$app/Contents/Info.plist"
plutil -lint -s "$app/Contents/Info.plist"

wait "$drawing"
for size in 16 32 128 256 512; do
  sips -z $size $size "$work/icon.png" --out "$work/icon.iconset/icon_${size}x$size.png"
  sips -z $((2 * size)) $((2 * size)) "$work/icon.png" \
    --out "$work/icon.iconset/icon_${size}x$size@2x.png"
done > /dev/null
iconutil -c icns -o "$app/Contents/Resources/FreeWheel.icns" "$work/icon.iconset"

# An app must not change once it is signed, so Python can't keep what it compiles later on.
find "$python" -name __pycache__ -prune -exec rm -rf {} +
"$python/bin/python$short" -IB -m compileall -q -j 0 --invalidation-mode unchecked-hash \
  -s "$app/Contents/Resources" "$lib"

# --- Its programs: for this processor only, for old systems too, and signed -------------
# "Ad hoc", without a name: that needs no account at Apple, and Macs with Apple silicon run
# nothing without a signature.
while IFS= read -r -d '' file; do
  [[ $(file -b "$file") == *Mach-O* ]] || continue
  if [[ $(lipo -archs "$file") != arm64 ]]; then lipo "$file" -thin arm64 -output "$file"; fi
  needs=$(otool -l "$file" | awk '$1 == "minos" || ($1 == "version" && old) { print $2; exit }
    $2 == "LC_VERSION_MIN_MACOSX" { old = 1 }')
  if [ "$(printf '%s\n' "$needs" "$oldest" | sort -V | tail -1)" != "$oldest" ]; then
    echo "${file#"$app"/} needs macOS $needs, more than $oldest"
    exit 1
  fi
  codesign --force --sign - "$file" 2> /dev/null
done < <(find "$python" -type f \( -name '*.so' -o -name '*.dylib' -o -path '*/bin/*' \) -print0)
codesign --force --sign - "$app"
codesign --verify --strict --deep "$app"
# On GitHub the home folder says nothing: others built parts of this there, and theirs has the
# same name.
private=$HOME/
[ -z "${GITHUB_ACTIONS:-}" ] || private=$PWD/
if grep -rlF "$private" "$app"; then
  echo "These name a folder of the computer that built them"
  exit 1
fi

# --- The file ---------------------------------------------------------------------------
ln -s /Applications "$disk/Applications"
cp "apps/macos/How to open FreeWheel.txt" "$disk"
file=FreeWheel-$version-macos-arm64.dmg
# Something on GitHub's Macs sometimes holds on to the disk for a moment.
for try in 1 2 3; do
  hdiutil create -quiet -volname "FreeWheel $version" -srcfolder "$disk" -fs HFS+ -format ULMO \
    -ov "$out/$file" && break
  [ $try -lt 3 ] || exit 1
  sleep 5
done
(cd "$out" && shasum -a 256 "$file" > "$file.sha256")
du -sh "$app" "$python"/lib "$lib"/site-packages/* "$page" | sort -h | tail -8
ls -l "$out"

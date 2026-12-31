#!/usr/bin/env python3
"""Enable one key in the installed common environment after a verified release."""
import json
import os
from pathlib import Path
import signal
import stat
import subprocess
import sys
import tempfile
import time

KEY = b'BUILD_PACKAGE_REVIEW_ENABLED='
# Restart only application units. Advertise the capability after both validation
# workers are ready. The other workers also use the literal common environment.
UNITS = ('gp-worker-video', 'gp-worker-image', 'gp-worker-export',
         'gp-worker-project-publication', 'gp-worker-game-validation',
         'gp-worker-webgl', 'gp-api')


def enabled_contents(original):
    lines = original.splitlines(keepends=True)
    matches = [i for i, line in enumerate(lines) if line.startswith(KEY)]
    if not matches:
        newline = b'\n' if original and not original.endswith(b'\n') else b''
        return original + newline + KEY + b'true\n'
    if len(matches) != 1:
        raise ValueError('duplicate key')
    index = matches[0]
    if lines[index].rstrip(b'\n') == KEY + b'true':
        return original
    if lines[index].rstrip(b'\n') != KEY + b'false':
        raise ValueError('invalid flag')
    lines[index] = KEY + b'true\n'
    return b''.join(lines)


def replace_if_unchanged(path, expected, contents):
    # Never publish a partially written environment or overwrite another edit.
    target = tempfile.NamedTemporaryFile(dir=path.parent, prefix='.review-', delete=False)
    tmp = Path(target.name)
    try:
        with target:
            target.write(contents)
            target.flush()
            os.fsync(target.fileno())
        if path.is_symlink() or path.read_bytes() != expected:
            raise RuntimeError('concurrent change')
        os.replace(tmp, path)
    finally:
        tmp.unlink(missing_ok=True)


def command(*args, timeout=10):
    # Inspect only the requested metadata. Keep command output and env private.
    return subprocess.run(args, stdin=subprocess.DEVNULL, capture_output=True,
                          text=True, timeout=timeout, check=True).stdout.strip()


def ready(unit, image, enabled):
    if command('systemctl', '--user', 'is-active', unit + '.service') != 'active':
        return False
    if command('podman', 'inspect', '--format', '{{.Image}}', unit) != image:
        return False
    flag = command('podman', 'exec', unit, 'node', '-p', 'process.env.BUILD_PACKAGE_REVIEW_ENABLED ?? "false"')
    if flag != ('true' if enabled else 'false'):
        return False
    if unit == 'gp-api':
        def get(route):
            return json.loads(command('podman', 'exec', unit, 'wget', '-qO-', 'http://localhost:4000/api/' + route))
        health = get('health')
        config = get('public/upload-config')
        return (health.get('ok') is True and health.get('checks', {}).get('db') == 'ok'
                and config.get('ok') is True and config['data'].get('buildPackageReviewEnabled', False) is enabled)
    return True


def restart(unit, image, enabled):
    command('systemctl', '--user', 'restart', unit + '.service', timeout=90)
    deadline = time.monotonic() + 60
    while time.monotonic() < deadline:
        time.sleep(2)
        try:
            if ready(unit, image, enabled):
                return
        except (subprocess.SubprocessError, ValueError, KeyError):
            continue
    raise RuntimeError('unit did not become ready')


def activate(path):
    info = path.lstat()
    if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_uid != os.geteuid():
        raise RuntimeError('unexpected environment file')
    original = path.read_bytes()
    enabled = enabled_contents(original)
    images = {unit: command('podman', 'inspect', '--format', '{{.Image}}', unit) for unit in UNITS}
    if len(set(images.values())) != 1 or not all(images.values()):
        raise RuntimeError('mixed release')
    if not all(ready(unit, images[unit], original == enabled) for unit in UNITS):
        raise RuntimeError('unexpected initial state')
    if original == enabled:
        return
    touched = []
    replace_if_unchanged(path, original, enabled)
    try:
        for unit in UNITS:
            touched.append(unit)
            restart(unit, images[unit], True)
        if not all(ready(unit, images[unit], True) for unit in UNITS):
            raise RuntimeError('post-activation checks failed')
    except BaseException:
        # Restore only our own edit. Never replace a changed operator file,
        # start another image, or touch the pod, DB, storage or migration state.
        if path.read_bytes() == enabled:
            replace_if_unchanged(path, enabled, original)
            failures = []
            for unit in reversed(touched):
                try:
                    restart(unit, images[unit], False)
                except Exception:
                    failures.append(unit)
            if failures:
                print('Check restored application units:', ', '.join(failures), file=sys.stderr)
            else:
                print('Restored previous build review setting on the same release.', file=sys.stderr)
        raise


if __name__ == '__main__':
    import fcntl

    try:
        target = Path(sys.argv[1])
        # Keep handling recovery if the SSH client disconnects during a restart.
        signal.signal(signal.SIGHUP, signal.SIG_IGN)
        directory = os.open(target.parent, os.O_DIRECTORY)
        try:
            fcntl.flock(directory, fcntl.LOCK_EX | fcntl.LOCK_NB)
            activate(target)
            os.fsync(directory)
        finally:
            os.close(directory)
    except BaseException:
        sys.exit('Build review activation failed. Check runtime health and common environment on the host.')
    print('Build review enabled. All application units and public configuration verified.')

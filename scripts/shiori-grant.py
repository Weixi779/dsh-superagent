#!/usr/bin/env python3
"""Store a grant-only project key in the current macOS login keychain. No secret arguments or output."""
import hashlib
import os
import re
import subprocess
import sys
from pathlib import Path

service = "dsh.shiori.openai-grant"
dialog = """
tell current application
  activate
  set entered to display dialog "请粘贴仅有赠送额度的 OpenAI 项目 API Key。密钥只存入本机登录钥匙串。若该组织有付费余额、自动充值或后付费，请取消。" default answer "" with hidden answer with title "Shiori · 仅使用赠送额度" buttons {"取消", "存入钥匙串"} default button "存入钥匙串" cancel button "取消"
  return text returned of entered
end tell
"""

def main():
    if sys.platform != "darwin" or len(sys.argv) != 2 or not os.path.isabs(sys.argv[1]):
        sys.exit("Usage on macOS: python3 scripts/shiori-grant.py /absolute/path/to/stateDir")
    state = Path(sys.argv[1])
    if not (state / "shiori.json").is_file():
        sys.exit("Missing shiori.json in this state directory")
    account = hashlib.sha256(str(state).encode()).hexdigest()[:24]
    prompt = subprocess.run(["/usr/bin/osascript", "-e", dialog], capture_output=True)
    if prompt.returncode:
        sys.exit("No key stored. The input dialog was dismissed or unavailable.")
    secret = prompt.stdout.strip()
    if not re.fullmatch(rb"sk-proj-[A-Za-z0-9_-]{24,500}", secret):
        sys.exit("No key stored. Expected a project API key starting with sk-proj-.")
    # Interactive stdin avoids process arguments and shell history. Capture even the utility's diagnostics.
    command = f"add-generic-password -U -a {account} -s {service} -w ".encode() + secret + b"\n"
    saved = subprocess.run(["/usr/bin/security", "-i"], input=command, capture_output=True)
    check = subprocess.run(["/usr/bin/security", "find-generic-password", "-a", account, "-s", service, "-w"], capture_output=True)
    if saved.returncode or check.returncode or check.stdout.strip() != secret:
        sys.exit("Could not verify the keychain entry. Check login keychain access.")
    print("Verified Shiori project key in the login keychain.")

if __name__ == "__main__":
    main()

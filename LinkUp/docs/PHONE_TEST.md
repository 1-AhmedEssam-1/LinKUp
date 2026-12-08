# Phone testing and friend-only chat

## Start and open

1. In LinkUp, stop the old Node server with Ctrl+C and run `node network/server.js` again. A running old process keeps old API handlers even if the JS files on disk changed. No database reset is needed: startup adds the friendships table without deleting messages/users.
2. Connect laptop and phone to the same trusted Wi-Fi. The laptop's checked Wi-Fi IPv4 address was `192.168.1.11` on 2026-12-08.
3. On the phone, open `http://192.168.1.11:3000/signin`. Do not use localhost on the phone. The server startup also prints phone URLs in case DHCP changes the address.
4. Register/log in with a second account on the phone. The laptop and phone can use different accounts; two ordinary tabs in one browser share login cookies.
5. On either device, press + or Friend Requests. Enter the other person's exact username and send a request.
6. On the recipient device, open Friend Requests and Accept. A sent request alone does not enable chat. After acceptance, both accounts appear under Chats; tap a username to start.
7. Send replies, test multiline/Arabic text, refresh and check history. Put one phone in airplane mode while the other sends numbered messages, restore Wi-Fi without refreshing, and check recovery.

Decline rejects an incoming request; Cancel removes an outgoing pending request. Requests are persisted. Only the recipient can accept/decline, and only the sender can cancel. Crossed requests do not automatically establish friendship. Existing old messages are preserved but chat access requires explicit accepted friendship.

## If the phone cannot connect

Try `http://192.168.1.11:3000/health` on the phone. A timeout is a reachability issue rather than a login problem. Keep Node running, confirm Wi-Fi/IP and check that the hotspot/router does not isolate devices.

A narrow inbound rule named `LinkUp local Wi-Fi TCP 3000` was created successfully after Windows administrator approval. It is enabled and allows only Node.js/TCP 3000 from LocalSubnet devices. If the rule is later removed, open PowerShell as Administrator and run the reviewed script from this repository:

```powershell
& 'E:\GUC\Guc5\Net\project\LinkUp\scripts\allow-phone.ps1'
```

The rule permits only Node.js/TCP 3000 from LocalSubnet devices and leaves the firewall on. If your script execution policy blocks the file, run this equivalent command directly in the Administrator console:

```powershell
New-NetFirewallRule -DisplayName 'LinkUp local Wi-Fi TCP 3000' -Direction Inbound -Action Allow -Protocol TCP -LocalPort 3000 -Program 'E:\NodeJSInstallation\node.exe' -RemoteAddress LocalSubnet -Profile Any
```

The Wi-Fi was marked Public when checked; the narrow rule applies to the current profile without changing the network classification. This is local Wi-Fi access, not internet publishing. PostgreSQL stays bound to laptop loopback; phones never access the database directly.

## What was verified

Automated tests exercise actual Edge desktop/mobile-emulation contexts, private routing, pending/accepted permissions, request acceptance, names after live arrival/reload, and offline recovery. The native PostgreSQL schema was applied and the app responded through the laptop's Wi-Fi IPv4 address. A physical phone has not been operated by the agent; final device/router/firewall reachability must be checked using the URL above.

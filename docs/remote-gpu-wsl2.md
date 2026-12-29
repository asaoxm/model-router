# Use another PC's GPU through WSL2

This connects your laptop to a Windows 11 PC with an NVIDIA GPU. The PC runs the models inside WSL2, and the laptop uses
them as if they were local. Nothing is opened to the internet.

```
laptop (router2)  --SSH tunnel over your Wi-Fi-->  Windows PC  -->  WSL2: Ollama or training on the GPU
```

**On the same Wi-Fi or router you don't need Tailscale.** To reach the PC from somewhere else, see [Away from home](#away-from-home).

**Someone must be at the PC for steps 1 to 4.** After that you can do everything from the laptop.
These steps follow the official guides linked at the end. On our PC the shortcut below is in use, and steps 3 and 7 were run on
2026-12-29.

**Shortcut: SSH straight into Ubuntu.** With `networkingMode=Mirrored` under `[wsl2]` in the PC's `.wslconfig`, WSL shares the PC's address. Then you
can skip Windows' SSH server in step 4 and run `sudo apt install openssh-server` in Ubuntu instead. `ssh LINUX_USER@PC_IP` lands in Ubuntu, and
`ssh-copy-id LINUX_USER@PC_IP` sets up your key. Use this Linux name wherever the guide says `WINDOWS_USER`. Step 2 still matters.

Replace `PC_IP`, `WINDOWS_USER` and `Ubuntu` with your own values. `wsl -l -v` lists the Linux names.

## On the PC

### 1. Install the driver on Windows

Install the latest driver for your card from [NVIDIA](https://www.nvidia.com/drivers) and restart. **Do not install an NVIDIA driver inside WSL.** The
Windows driver is shared with WSL, and a Linux one breaks it.

Then, in PowerShell:

```powershell
wsl --update
wsl -l -v
```

`VERSION` must say 2. If it says 1, run `wsl --set-version Ubuntu 2`.

### 2. Keep the PC and WSL awake

A sleeping PC can't be reached. In PowerShell:

```powershell
powercfg /change standby-timeout-ac 0
notepad $env:USERPROFILE\.wslconfig
```

Put this in the file. WSL gets half the PC's memory unless you set `memory`. The two timeouts stop WSL from closing for 24 hours after you disconnect.

```ini
[wsl2]
memory=24GB
vmIdleTimeout=86400000

[general]
instanceIdleTimeout=86400000
```

Use about 75% of the PC's memory: `24GB` suits a 32 GB PC. Then turn on background services inside WSL. Open `/etc/wsl.conf`:

```bash
sudo nano /etc/wsl.conf
```

Make sure it contains this:

```ini
[boot]
systemd=true
```

Restart WSL from PowerShell. This closes anything running in it.

```powershell
wsl --shutdown
```

### 3. Check that WSL sees the GPU

Open Ubuntu and run:

```bash
nvidia-smi
```

It should show the GPU's name and memory. Note the memory. It decides which models fit.

### 4. Allow the laptop to connect

First tell Windows that your home Wi-Fi is trusted: Settings > Network & internet > your Wi-Fi or Ethernet > **Private network**. Do this only at home.

Open PowerShell **as administrator** and turn on Windows' SSH server, for devices on your own network only:

```powershell
Add-WindowsCapability -Online -Name OpenSSH.Server~~~~0.0.1.0
Start-Service sshd
Set-Service -Name sshd -StartupType Automatic
Set-NetFirewallRule -Name OpenSSH-Server-In-TCP -Profile Private -RemoteAddress LocalSubnet
```

Find the PC's address and your Windows user name:

```powershell
ipconfig | findstr IPv4
$env:USERNAME
```

Use the address of the Wi-Fi or Ethernet adapter, usually `192.168.x.x` or `10.x.x.x`. Ignore the one that belongs to WSL, usually `172.x.x.x`.
The router may change this address later. To keep it fixed, reserve it for the PC in your router's settings (often called "DHCP reservation").

**Never forward port 22 or 11434 on your router.** That would open the PC to the internet.

## From the laptop

### 5. Connect

In the laptop's WSL:

```bash
ssh WINDOWS_USER@PC_IP
```

The password is the Windows account password, not the PIN. You are now in the PC's Windows shell. Type `wsl -d Ubuntu` to enter its Linux.

An SSH key is safer than a password. Make one if you don't have one:

```bash
ssh-keygen -t ed25519
```

Add the line from the laptop's `~/.ssh/id_ed25519.pub` to one of these files on the PC:

- Normal account: `C:\Users\WINDOWS_USER\.ssh\authorized_keys`
- Administrator account: `C:\ProgramData\ssh\administrators_authorized_keys`, then in PowerShell as administrator:

```powershell
icacls C:\ProgramData\ssh\administrators_authorized_keys /inheritance:r /grant "Administrators:F" /grant "SYSTEM:F"
```

### 6. Run models on the PC

Inside the PC's WSL:

```bash
curl -fsSL https://ollama.com/install.sh | sh
```

```bash
ollama pull qwen3.5:4b-q4_K_M
```

Don't also run Ollama on the PC's Windows side, because both want port 11434. **Leave Ollama on its default local address. Never set
`OLLAMA_HOST=0.0.0.0`**: Ollama has no password, so anyone who reaches the port can use it.

On the laptop, open the tunnel and leave it running:

```bash
ssh -N -L 11436:127.0.0.1:11434 WINDOWS_USER@PC_IP
```

In a second terminal, check it:

```bash
curl http://127.0.0.1:11436/api/tags
```

It should list the PC's models. router2 accepts only local addresses, and the tunnel is one:

```bash
export OLLAMA_ORIGIN=http://127.0.0.1:11436
```

Scripts in `training/towers/` read `OLLAMA_ORIGIN`. The app's prompt optimizer reads `PROMPT_OPTIMIZER_OLLAMA_URL`. Port 11436 keeps the PC apart from
the laptop's own Ollama on 11434.

### 7. Prepare for fine-tuning (only when we start it)

Inside the PC's WSL, install Miniconda if `~/miniconda3` doesn't exist yet:

```bash
curl -fsSLO https://repo.anaconda.com/miniconda/Miniconda3-latest-Linux-x86_64.sh && bash Miniconda3-latest-Linux-x86_64.sh
```

Make a separate environment, so other projects stay as they are:

```bash
~/miniconda3/bin/conda create -n router2 python=3.12 pip
```

```bash
~/miniconda3/envs/router2/bin/pip install --index-url https://download.pytorch.org/whl/cu132 torch==2.16.0
```

```bash
~/miniconda3/envs/router2/bin/pip install transformers==5.27.1 peft==0.22.0 trl==1.21.0 bitsandbytes==0.51.0 accelerate==1.16.0 datasets==5.2.0
```

Recent NVIDIA cards need a recent PyTorch build; `cu132` is one. You don't need the separate CUDA toolkit. Then run a real calculation:

```bash
~/miniconda3/envs/router2/bin/python -c "import torch; x = torch.rand(2000, 2000, device='cuda'); print(torch.cuda.get_device_name(0), (x @ x).sum().item())"
```

Start long jobs inside `tmux`, so they continue if the connection drops. Keep files in the Linux home folder, because `/mnt/c` is much slower.

## Away from home

Use Tailscale only when the laptop and the PC are on different networks. It gives both a private address that works anywhere.

1. Install [Tailscale](https://tailscale.com/download) on both machines, **on Windows and not inside WSL**. Tailscale advises against running it in both.
2. Sign in to the same account on both.
3. On the PC, in PowerShell as administrator, also allow Tailscale addresses:

```powershell
Set-NetFirewallRule -Name OpenSSH-Server-In-TCP -Profile Any -RemoteAddress LocalSubnet,100.64.0.0/10
```

4. Use the PC's `100.x.y.z` address from the Tailscale app as `PC_IP`. Everything else stays the same.

To stop, sign out of Tailscale on the PC and run the firewall command from step 4 of the main guide again.

## If something fails

| Problem | Try |
|---|---|
| `nvidia-smi` not found in WSL | Run `/usr/lib/wsl/lib/nvidia-smi`. If that fails, update the Windows driver, then `wsl --update` and `wsl --shutdown` |
| GPU stopped working after installing packages in WSL | A Linux NVIDIA driver was probably installed. Remove it, then `wsl --shutdown` |
| `ssh` times out | Is the PC awake and on the same Wi-Fi? Has its address changed (`ipconfig`)? Is its network set to Private? Turn off any VPN on either machine |
| Still times out on the same Wi-Fi | Guest Wi-Fi and "client isolation" or "AP isolation" stop devices from seeing each other. Use the main Wi-Fi, or turn isolation off in the router |
| `wsl` fails over SSH with "file cannot be accessed" | Run `& "C:\Program Files\WSL\wsl.exe"` from PowerShell |
| The tunnel opens but `curl` is refused | WSL has stopped. Connect, run `wsl -d Ubuntu`, then `systemctl status ollama` |
| "no kernel image is available" in PyTorch | The PyTorch build is too old for the card. Install a CUDA 12.8 or newer build |
| Out of memory | Use a smaller model or shorter context, and close games and browsers on the PC |

## To disconnect

Close the tunnel with Ctrl+C. To remove access completely, run this on the PC as administrator:

```powershell
Stop-Service sshd; Set-Service -Name sshd -StartupType Disabled
```

## Sources

[NVIDIA: CUDA on WSL](https://docs.nvidia.com/cuda/wsl-user-guide/index.html) ·
[Tailscale: WSL2](https://tailscale.com/kb/1295/install-windows-wsl2) ·
[Microsoft: WSL settings](https://learn.microsoft.com/en-us/windows/wsl/wsl-config) ·
[Microsoft: OpenSSH on Windows](https://learn.microsoft.com/en-us/windows-server/administration/openssh/openssh_install_firstuse) ·
[Ollama on Linux](https://docs.ollama.com/linux) ·
[PyTorch install](https://pytorch.org/get-started/locally/)

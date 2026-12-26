use std::io::Read;
use std::os::windows::process::CommandExt;
use std::process::{Command, Stdio};
use std::sync::mpsc::{self, Receiver};
use std::sync::LazyLock;
use std::thread;
use std::time::{Duration, Instant};

use regex::Regex;
use serde::Serialize;

const MAX_COMMAND_CHARS: usize = 4_000;
const MIN_TIMEOUT_SECONDS: u64 = 5;
const MAX_TIMEOUT_SECONDS: u64 = 120;
const DEFAULT_TIMEOUT_SECONDS: u64 = 30;
const MAX_OUTPUT_BYTES: usize = 64 * 1024;
const PIPE_DRAIN_TIMEOUT: Duration = Duration::from_secs(2);
/// Keeps console windows from flashing for the GUI app and its helpers.
pub(crate) const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShellReview {
    allowed: bool,
    risk: String,
    reason: Option<String>,
    warnings: Vec<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShellRunResult {
    shell: String,
    command: String,
    exit_code: Option<i32>,
    stdout: String,
    stderr: String,
    duration_ms: u64,
    timed_out: bool,
    truncated: bool,
}

struct BlockRule {
    pattern: Regex,
    reason: &'static str,
}

fn compile_rules(rules: &[(&'static str, &'static str)]) -> Vec<BlockRule> {
    rules
        .iter()
        .map(|(pattern, reason)| BlockRule {
            pattern: Regex::new(*pattern).expect("shell block rule must compile"),
            reason: *reason,
        })
        .collect()
}

/// Commands that are too destructive or that would bypass another guarded
/// action. This is a guardrail, not a sandbox: the technician still reviews the
/// exact command before it runs.
static BLOCK_RULES: LazyLock<Vec<BlockRule>> = LazyLock::new(|| {
    const RULES: &[(&'static str, &'static str)] = &[
        (r"\bdiskpart\b", "Disk partitioning is not allowed."),
        (
            r"\bformat(?:\.com)?\s+[a-z]:",
            "Formatting a disk is not allowed.",
        ),
        (
            r"\b(?:clear|initialize|format|remove|set|add|resize)-disk\b",
            "Disk and partition changes are not allowed.",
        ),
        (
            r"\b(?:clear|remove|set|add|resize|new)-partition\b",
            "Disk and partition changes are not allowed.",
        ),
        (r"\bbcdedit\b", "Boot configuration changes are not allowed."),
        (
            r"\b(?:bootrec|bootsect|bcdboot)\b",
            "Boot repair commands are not allowed.",
        ),
        (r"\breagentc\b", "Recovery configuration changes are not allowed."),
        (
            r"\bvssadmin\s+delete\b",
            "Deleting volume shadow copies is not allowed.",
        ),
        (r"\bwbadmin\s+delete\b", "Deleting backups is not allowed."),
        (
            r"\bwevtutil\s+cl\b|\bclear-eventlog\b",
            "Clearing the event log is not allowed.",
        ),
        (r"\bcipher\s+/w\b", "Wiping free space is not allowed."),
        (
            r"\bmanage-bde\b.*\s-off\b",
            "Turning off BitLocker is not allowed.",
        ),
        (
            r"\bfsutil\s+usn\s+deletejournal\b",
            "Deleting the USN journal is not allowed.",
        ),
        (
            r"\bchkdsk\b.*\s/[fr]\b",
            "A full disk check can lock the volume. Use chkdsk /scan instead.",
        ),
        (
            r"\b(?:stop-process|taskkill)\b",
            "Use stop_process for process termination.",
        ),
        (
            r"\bwmic\s+process\b.*\b(?:delete|call\s+terminate)\b",
            "Use stop_process for process termination.",
        ),
        (
            r"\bwmic\s+service\b.*\bcall\s+(?:change|start|stop|delete|create)\b",
            "Use service_action for service control.",
        ),
        (
            r"\bmpcmdrun\b.*-removedefinitions\b",
            "Removing Defender definitions is not allowed.",
        ),
        (
            r"\[system\.io\.(?:file|directory)\]::delete\b",
            "Direct file API deletion is not allowed.",
        ),
        (
            r"\.(?:stop|kill|terminate|delete|remove)\s*\(",
            "Calling a stop, kill, or delete method is not allowed.",
        ),
        (
            r"\b(?:invoke-cimmethod|invoke-wmimethod)\b.*\b(?:stop|start|delete|create|terminate|changestartmode)\b",
            "WMI method calls that change state are not allowed.",
        ),
        (
            r"\b(?:sc|net)\s+(?:stop|start|delete|config|pause|continue)\b",
            "Use service_action for service control.",
        ),
        (
            r"\b(?:stop|start|restart|set|new|remove)-service\b",
            "Use service_action for service control.",
        ),
        (
            r"\b(?:schtasks|register-scheduledtask|unregister-scheduledtask|new-scheduledtask|set-scheduledtask|disable-scheduledtask|enable-scheduledtask)\b",
            "Scheduled task changes are not allowed.",
        ),
        (
            r"\b(?:set|add)-mppreference\b|\b(?:disablerealtimemonitoring|disableioavprotection|disablebehaviormonitoring|disablescriptscanning)\b",
            "Changing Defender settings is not allowed.",
        ),
        (
            r"\bnetsh\s+(?:advfirewall|firewall)\b",
            "Changing firewall settings is not allowed.",
        ),
        (
            r"\b(?:new|set|remove|disable|enable)-netfirewallrule\b",
            "Changing firewall settings is not allowed.",
        ),
        (
            r"\bset-netfirewallprofile\b",
            "Changing firewall settings is not allowed.",
        ),
        (
            r"\bset-executionpolicy\b",
            "Changing the PowerShell execution policy is not allowed.",
        ),
        (
            r"\b(?:enable|disable)-psremoting\b",
            "Enabling PowerShell remoting is not allowed.",
        ),
        (
            r"\bwinrm\s+(?:create|set|delete|quickconfig)\b",
            "Changing WinRM is not allowed.",
        ),
        (r"\bauditpol\b.*/clear\b", "Clearing the audit policy is not allowed."),
        (
            r"\b(?:net\s+user|net\s+localgroup)\b.*/(?:add|delete)\b|\bnet\s+user\s+\S+\s+\S+|\bnet\s+accounts\s+\S+",
            "Account changes are not allowed.",
        ),
        (
            r"\b(?:new|remove|rename|set|disable|enable)-(?:localuser|localgroup|localgroupmember)\b|\b(?:new|set|remove|disable|enable)-ad(?:user|computer|group|organizationalunit)\b|\b(?:dsadd|dsmod|dsrm)\b",
            "Account changes are not allowed.",
        ),
        (r"-encodedcommand\b", "Encoded commands are not allowed."),
        (
            r"\bfrombase64string\b",
            "Decoding and running hidden commands is not allowed.",
        ),
        (
            r"\b(?:invoke-expression|iex)\b",
            "Invoke-Expression and iex are not allowed.",
        ),
        (
            r"\b(?:downloadstring|downloaddata)\b",
            "Running downloaded content is not allowed.",
        ),
        (
            r"\b(?:curl|wget|iwr|invoke-webrequest)\b.*\|\s*(?:iex|invoke-expression|sh|bash|cmd|powershell|pwsh)\b",
            "Running downloaded content is not allowed.",
        ),
        (
            r"\[scriptblock\]::create\b|\badd-type\b|\[reflection\.assembly\]",
            "Compiling or running generated code is not allowed.",
        ),
        (
            r"\b(?:mshta|regsvr32|rundll32)\b.*(?:https?|ftp)",
            "Running remote content is not allowed.",
        ),
        (
            r"\bmshta(?:\.exe)?\b.*(?:javascript:|vbscript:|\.(?:hta|htm|html|vbs|js)\b)",
            "Running HTML applications is not allowed.",
        ),
        (
            r"\b(?:wscript|cscript)(?:\.exe)?\b.*\.(?:vbs|vbe|js|jse|wsf|wsh)\b",
            "Windows Script Host execution is not allowed.",
        ),
        (
            r"\bcertutil\b.*(?:-decode|-urlcache)\b",
            "Certutil download and decode tricks are not allowed.",
        ),
        (r"\bbitsadmin\b|\bstart-bitstransfer\b", "BITS transfers are not allowed."),
        (
            r"\b(?:new-pssession|enter-pssession|invoke-command)\b",
            "Remote execution is not allowed.",
        ),
        (
            r"\b(?:ssh|scp|ftp|telnet)\b",
            "Remote shell and file transfer commands are not allowed.",
        ),
        (
            r"\b(?:start-job|start-threadjob|register-job)\b",
            "Background jobs are not allowed.",
        ),
        (
            r"\b(?:shutdown|restart-computer|stop-computer|systemreset|reset-computer)\b",
            "Restart, shutdown, and reset are not allowed.",
        ),
        (
            r"\bdism\b.*/(?:reset|apply-image|apply-unattend|add-driver|remove-driver|enable-feature|disable-feature|add-package|remove-package)\b",
            "Windows image and feature changes are not allowed.",
        ),
        (
            r"\b(?:runas|psexec|paexec)\b",
            "Elevation and remote execution tools are not allowed.",
        ),
        (
            r"\bstart-process\b[\s\S]*-verb\s*:?\s*runas\b",
            "Elevation prompts are not allowed.",
        ),
        (
            r"\bstart-process\b[\s\S]*-credential\b",
            "Running an app as another user is not allowed.",
        ),
        (
            r"\bstart-process\b[\s\S]*-windowstyle\s*:?\s*hidden\b",
            "Hidden process launches are not allowed.",
        ),
        (
            r"\bstart-process\b[\s\S]*-wait\b",
            "Do not wait for a launched app. Start it without -Wait.",
        ),
        (
            r"\bwait-process\b|\.waitforexit\s*\(",
            "Do not wait for a launched app. Start it without waiting.",
        ),
        (
            r"\bstart\s+[\s\S]*/wait\b",
            "Do not wait for a launched app. Start it without /wait.",
        ),
        (
            r"\bpnputil\b.*/(?:add-driver|delete-driver)\b",
            "Driver installation is not allowed.",
        ),
        (
            r"\b(?:add|remove)-windowsdriver\b",
            "Driver installation is not allowed.",
        ),
        (
            r"\b(?:enable|disable)-windowsoptionalfeature\b",
            "Windows feature changes are not allowed.",
        ),
        (
            r"\b(?:install|uninstall)-windowsfeature\b",
            "Windows feature changes are not allowed.",
        ),
        (
            r"\bpowercfg\b.*(?:-|/)(?:hibernate|h)\s+off\b",
            "Disabling hibernation is not allowed.",
        ),
        (
            r"\bpowercfg\b.*(?:-|/)(?:change|setactive)\b",
            "Power plan changes must use the Configure screen.",
        ),
        (
            r"\bnetsh\s+(?:winsock\s+reset|int(?:erface)?\s+ip\s+reset)\b",
            "Resetting the network stack is not allowed.",
        ),
        (
            r"\b(?:route|arp)\s+(?:add|delete|change|-s|-d)\b",
            "Network route changes are not allowed.",
        ),
        (
            r"\bipconfig\b.*/(?:release|release6)\b",
            "Releasing the network address is not allowed.",
        ),
        (
            r"\b(?:set-location|push-location|cd|chdir)\b.*(?:c:\\windows|c:\\program files|c:\\programdata|c:\\users|\$env:windir|\$env:systemroot|\$env:userprofile|\$env:programfiles|\$env:programdata)",
            "Changing the working directory to a protected folder is not allowed.",
        ),
        (
            r"\btakeown\b.*(?:windows|system32|program files|programdata)",
            "Changing ownership of system files is not allowed.",
        ),
        (
            r"\bicacls\b.*(?:windows|system32|program files|programdata).*(?:grant|setowner|reset)",
            "Changing permissions on system files is not allowed.",
        ),
        (
            r"\bset-acl\b.*(?:windows|system32|program files|programdata)",
            "Changing permissions on system files is not allowed.",
        ),
        (
            r"(?:c:\\users(?:\\[^\\\s|;&]+)?|c:\\program files(?: \(x86\))?|c:\\programdata|c:\\recovery|c:\\boot|c:\\system volume information|\$env:userprofile|\$env:appdata|\$env:localappdata|\$env:programfiles(?:\(x86\))?|\$\{env:programfiles\(x86\)\}|\$env:programdata|\$env:commonprogramfiles)\s*\|\s*(?:remove-item|ri|del|erase|rd|rmdir|deltree|clear-content|clc|clear-recyclebin)\b",
            "Deleting a protected folder through a pipeline is not allowed.",
        ),
        (
            r"\b(?:remove-item|del|erase|rd|rmdir|clear-content)\b.*(?:system32|winsxs|syswow64|bootmgr)\b",
            "Deleting protected Windows files is not allowed.",
        ),
        (
            r"\b(?:set-content|add-content|out-file|new-item|copy-item|move-item|rename-item|expand-archive)\b.*(?:c:\\windows|system32|syswow64|winsxs)",
            "Writing to protected Windows folders is not allowed.",
        ),
        (
            r"\b(?:invoke-webrequest|iwr|curl|wget)\b.*-outfile\b.*(?:c:\\windows|system32|syswow64|winsxs)",
            "Writing to protected Windows folders is not allowed.",
        ),
        (r"\bwmic\b.*/format:", "WMIC format files are not allowed."),
    ];

    compile_rules(RULES)
});

/// Registry writes are opt-in. Reads through `reg query` and
/// `Get-ItemProperty` stay available when this list is active.
static REGISTRY_BLOCK_RULES: LazyLock<Vec<BlockRule>> = LazyLock::new(|| {
    compile_rules(&[
        (
            r"\breg(?:\.exe)?\s+(?:add|delete|import|copy|restore|load|unload)\b",
            "Registry changes are not allowed. Enable registry changes in AI settings.",
        ),
        (
            r"\bregedit(?:\.exe)?\b[\s\S]*(?:/s\b|\.reg\b)",
            "Registry changes are not allowed. Enable registry changes in AI settings.",
        ),
        (
            r"\bstart-process\b[\s\S]*\breg(?:\.exe)?\b[\s\S]*\b(?:add|delete|import|copy|restore|load|unload)\b",
            "Registry changes are not allowed. Enable registry changes in AI settings.",
        ),
        (
            r"\b(?:set|new|remove|rename)-itemproperty\b",
            "Registry changes are not allowed. Enable registry changes in AI settings.",
        ),
        (
            r"\b(?:new|remove|set)-item\b.*(?:hklm:|hkcu:|hkey_)",
            "Registry changes are not allowed. Enable registry changes in AI settings.",
        ),
        (
            r"\[microsoft\.win32\.registry\]",
            "Direct registry access is not allowed. Enable registry changes in AI settings.",
        ),
    ])
});

static REGISTRY_WRITE_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"\breg(?:\.exe)?\s+(?:add|delete|import|copy|restore|load|unload)\b|\bregedit(?:\.exe)?\b[\s\S]*(?:/s\b|\.reg\b)|\bstart-process\b[\s\S]*\breg(?:\.exe)?\b[\s\S]*\b(?:add|delete|import|copy|restore|load|unload)\b",
    )
    .expect("registry writer matcher must compile")
});

static DELETE_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"\b(?:remove-item|ri|del|erase|rd|rmdir|deltree|clear-content|clc|clear-recyclebin)\b|(?:^|[\r\n;|&]\s*)rm\s")
        .expect("delete matcher must compile")
});

static HIGH_RISK_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"\b(?:remove|delete|del|clear|stop|disable|restart|shutdown|format|set|new|add|copy|move|rename|reg|regedit|sc|net|takeown|icacls|netsh|runas|taskkill|stop-process|invoke-expression|iex|install|uninstall|update|write|out-file|export)\b",
    )
    .expect("risk matcher must compile")
});

static READ_ONLY_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"^\s*(?:\$[a-z0-9_]+\s*=\s*)?(?:get-|test-|resolve-|measure-|select-|sort-|where-|foreach-|format-|out-|write-output|dir\b|where\.exe\b|ipconfig\b|systeminfo\b|tasklist\b|netstat\b|whoami\b|ping\b|tracert\b|nslookup\b|driverquery\b|tree\b|type\b|more\b|find\b|findstr\b)",
    )
    .expect("read-only matcher must compile")
});

static NETWORK_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"\b(?:invoke-webrequest|invoke-restmethod|iwr|curl|wget|ftp|scp|ssh|bitsadmin|test-netconnection)\b",
    )
    .expect("network matcher must compile")
});

static LAUNCH_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"\bstart-process\b|\bstart\s+").expect("launch matcher must compile")
});

static FORCE_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?:-force\b|/f\b|/q\b|--force\b)")
        .expect("force matcher must compile")
});

static WINDOWS_PATH_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?:c:\\windows|\$env:windir|\$env:systemroot|system32|winsxs|syswow64)")
        .expect("windows path matcher must compile")
});

static ANSI_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"\x1b\[[0-9;?]*[A-Za-z]").expect("ANSI matcher must compile")
});

static PARENT_SEGMENT_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?:^|[\s\\/])\.\.(?:[\s\\/]|$)").expect("parent segment matcher must compile")
});

fn normalize_shell(shell: &str) -> Result<&'static str, String> {
    let normalized = shell.trim().to_ascii_lowercase();
    match normalized.as_str() {
        "powershell" | "powershell.exe" => Ok("powershell"),
        "cmd" | "cmd.exe" => Ok("cmd"),
        _ => Err("Shell must be powershell or cmd.".to_string()),
    }
}

fn validate_command(command: &str) -> Result<&str, String> {
    let trimmed = command.trim();
    if trimmed.is_empty() {
        return Err("Provide a command to run.".to_string());
    }
    if trimmed.chars().count() > MAX_COMMAND_CHARS {
        return Err(format!(
            "The command is longer than {MAX_COMMAND_CHARS} characters."
        ));
    }
    if trimmed.contains('\0') {
        return Err("The command contains an invalid null character.".to_string());
    }
    Ok(trimmed)
}

fn contains_root(lower: &str, root: &str, allow_temp: bool) -> bool {
    let mut from = 0;

    while let Some(position) = lower[from..].find(root) {
        let rest = lower[position + root.len()..]
            .trim_start_matches(|character| character == '\\' || character == '/');
        if allow_temp {
            let is_temp = rest.starts_with("temp")
                && rest[4..]
                    .chars()
                    .next()
                    .is_none_or(|character| matches!(character, '\\' | '/' | '*' | '?' | '"' | '\''));
            if is_temp {
                from = position + root.len();
                continue;
            }
        }
        return true;
    }

    false
}

fn targets_windows_root(lower: &str) -> bool {
    ["c:\\windows", "$env:windir", "$env:systemroot"]
        .iter()
        .any(|root| contains_root(lower, *root, true))
}

fn targets_drive_root(lower: &str) -> bool {
    let bytes = lower.as_bytes();

    for index in 0..bytes.len().saturating_sub(2) {
        if !bytes[index].is_ascii_alphabetic()
            || bytes[index + 1] != b':'
            || bytes[index + 2] != b'\\'
        {
            continue;
        }
        if index > 0 && bytes[index - 1].is_ascii_alphanumeric() {
            continue;
        }

        if matches!(
            bytes.get(index + 3).copied(),
            None | Some(
                b' ' | b'\t'
                    | b'\r'
                    | b'\n'
                    | b'"'
                    | b'\''
                    | b'*'
                    | b'?'
                    | b';'
                    | b'|'
                    | b'&'
                    | b')'
            )
        ) {
            return true;
        }
    }

    for root in ["$env:systemdrive\\", "$env:homedrive\\"] {
        if let Some(position) = lower.find(root) {
            let rest = &lower[position + root.len()..];
            if rest.is_empty()
                || matches!(
                    rest.chars().next(),
                    Some('*' | '?' | '"' | '\'' | ' ' | '\t' | '\r' | '\n')
                )
            {
                return true;
            }
        }
    }

    false
}

fn targets_folder_root(lower: &str, root: &str) -> bool {
    let mut from = 0;

    while let Some(position) = lower[from..].find(root) {
        let rest = lower[position + root.len()..]
            .trim_start_matches(|character| character == '\\' || character == '/');
        if rest.is_empty() || matches!(rest.chars().next(), Some('*' | '?')) {
            return true;
        }
        from = position + root.len();
    }

    false
}

fn targets_app_root(lower: &str) -> bool {
    [
        "c:\\program files (x86)",
        "c:\\program files",
        "c:\\programdata",
        "c:\\recovery",
        "c:\\boot",
        "c:\\system volume information",
        "$env:programfiles(x86)",
        "${env:programfiles(x86)}",
        "$env:programfiles",
        "$env:programdata",
        "$env:commonprogramfiles",
    ]
    .iter()
    .any(|root| targets_folder_root(lower, *root))
}

fn targets_profile_root(lower: &str) -> bool {
    for root in ["$env:userprofile", "$env:appdata", "$env:localappdata"] {
        let mut from = 0;

        while let Some(position) = lower[from..].find(root) {
            let rest = lower[position + root.len()..]
                .trim_start_matches(|character| character == '\\' || character == '/');
            if rest.is_empty() || rest.starts_with('*') {
                return true;
            }
            from = position + root.len();
        }
    }

    if let Some(position) = lower.find("c:\\users") {
        let rest = lower[position + "c:\\users".len()..]
            .trim_start_matches(|character| character == '\\' || character == '/');
        if rest.is_empty() {
            return true;
        }
        if let Some(separator) = rest.find(|character| character == '\\' || character == '/') {
            let after_profile = rest[separator + 1..]
                .trim_start_matches(|character| character == '\\' || character == '/');
            if after_profile.is_empty() || after_profile.starts_with('*') {
                return true;
            }
        } else {
            return true;
        }
    }

    false
}

fn targets_registry(lower: &str) -> bool {
    let touches_registry =
        lower.contains("hklm:") || lower.contains("hkcu:") || lower.contains("hkey_");
    if !touches_registry {
        return false;
    }

    [
        "remove-item",
        "remove-itemproperty",
        "clear-item",
        "set-item",
        "set-itemproperty",
        "new-item",
        "new-itemproperty",
        "rename-item",
        "rename-itemproperty",
    ]
    .iter()
    .any(|verb| lower.contains(*verb))
}

fn blocked_reason(lower: &str, allow_registry: bool) -> Option<&'static str> {
    for rule in BLOCK_RULES.iter() {
        if rule.pattern.is_match(lower) {
            return Some(rule.reason);
        }
    }

    if !allow_registry {
        for rule in REGISTRY_BLOCK_RULES.iter() {
            if rule.pattern.is_match(lower) {
                return Some(rule.reason);
            }
        }
        if targets_registry(lower) {
            return Some("Registry changes are not allowed. Enable registry changes in AI settings.");
        }
    }

    if DELETE_RE.is_match(lower) {
        if PARENT_SEGMENT_RE.is_match(lower) {
            return Some("Delete paths with parent-directory segments are not allowed.");
        }
        if targets_windows_root(lower) {
            return Some("Deleting the Windows folder or its system paths is not allowed.");
        }
        if targets_drive_root(lower) {
            return Some("Deleting a whole drive is not allowed.");
        }
        if targets_app_root(lower) {
            return Some("Deleting a whole system application folder is not allowed.");
        }
        if targets_profile_root(lower) {
            return Some("Deleting a whole user profile or AppData folder is not allowed.");
        }
    }

    None
}

fn risk_level(lower: &str) -> &'static str {
    if lower.starts_with("reg query") || lower.starts_with("reg.exe query") {
        "low"
    } else if HIGH_RISK_RE.is_match(lower) {
        "high"
    } else if READ_ONLY_RE.is_match(lower) {
        "low"
    } else {
        "medium"
    }
}

fn collect_warnings(lower: &str) -> Vec<String> {
    let mut warnings = Vec::new();

    if DELETE_RE.is_match(lower) {
        warnings.push("Deletes files or folders. Review every path.".to_string());
    }
    if LAUNCH_RE.is_match(lower) {
        warnings.push("Launches a separate app or process.".to_string());
    }
    if NETWORK_RE.is_match(lower) {
        warnings.push("Uses the network.".to_string());
    }
    if FORCE_RE.is_match(lower) {
        warnings.push("Forces the operation without further prompts.".to_string());
    }
    if WINDOWS_PATH_RE.is_match(lower) {
        warnings.push("Touches the Windows folder or a protected system path.".to_string());
    }

    warnings.truncate(4);
    warnings
}

fn review(shell: &str, command: &str, allow_registry: bool) -> Result<ShellReview, String> {
    normalize_shell(shell)?;
    let command = validate_command(command)?;
    let lower = command.to_lowercase();
    let mut warnings = collect_warnings(&lower);

    if allow_registry
        && (REGISTRY_WRITE_RE.is_match(&lower)
            || targets_registry(&lower)
            || lower.contains("[microsoft.win32.registry]"))
    {
        warnings.push("Changes the Windows registry.".to_string());
        warnings.truncate(4);
    }

    if let Some(reason) = blocked_reason(&lower, allow_registry) {
        return Ok(ShellReview {
            allowed: false,
            risk: risk_level(&lower).to_string(),
            reason: Some(reason.to_string()),
            warnings,
        });
    }

    Ok(ShellReview {
        allowed: true,
        risk: risk_level(&lower).to_string(),
        reason: None,
        warnings,
    })
}

#[tauri::command]
pub fn review_shell_command(
    shell: String,
    command: String,
    allow_registry: Option<bool>,
) -> Result<ShellReview, String> {
    review(&shell, &command, allow_registry.unwrap_or(false))
}

#[tauri::command]
pub async fn run_shell_command(
    shell: String,
    command: String,
    timeout_seconds: Option<u64>,
    allow_registry: Option<bool>,
) -> Result<ShellRunResult, String> {
    let allow_registry = allow_registry.unwrap_or(false);
    let shell = normalize_shell(&shell)?;
    let command = validate_command(&command)?.to_string();
    let checked = review(shell, &command, allow_registry)?;
    if !checked.allowed {
        return Err(checked
            .reason
            .unwrap_or_else(|| "This command is blocked.".to_string()));
    }

    let timeout = timeout_seconds
        .unwrap_or(DEFAULT_TIMEOUT_SECONDS)
        .clamp(MIN_TIMEOUT_SECONDS, MAX_TIMEOUT_SECONDS);

    tauri::async_runtime::spawn_blocking(move || execute(shell, &command, timeout))
        .await
        .map_err(|error| format!("Command task failed: {error}"))?
}

fn system_tool(relative: &str) -> String {
    let root = std::env::var("SystemRoot").unwrap_or_else(|_| "C:\\Windows".to_string());
    format!("{root}\\System32\\{relative}")
}

fn execute(shell: &str, command: &str, timeout_seconds: u64) -> Result<ShellRunResult, String> {
    let started = Instant::now();
    let mut process = if shell == "cmd" {
        let mut process = Command::new(system_tool("cmd.exe"));
        process.args(["/D", "/C", command]);
        process
    } else {
        // Keep the console encodings predictable without changing the command
        // the technician reviewed.
        let script = format!(
            "$OutputEncoding = [System.Text.UTF8Encoding]::new(); [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new();\n{command}"
        );
        let mut process = Command::new(system_tool(
            "WindowsPowerShell\\v1.0\\powershell.exe",
        ));
        process.args(["-NoProfile", "-NonInteractive", "-Command", script.as_str()]);
        process
    };

    // Never start in the app folder. A relative delete should not remove the
    // installation, so a generated command starts in the user's temp folder.
    process.current_dir(std::env::temp_dir());
    process
        .creation_flags(CREATE_NO_WINDOW)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    let mut child = process
        .spawn()
        .map_err(|error| format!("Windows could not start {shell}: {error}"))?;

    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "Could not capture command output.".to_string())?;
    let stderr = child
        .stderr
        .take()
        .ok_or_else(|| "Could not capture command errors.".to_string())?;

    let (stdout_tx, stdout_rx) = mpsc::channel();
    thread::spawn(move || {
        let _ = stdout_tx.send(read_capped(stdout));
    });
    let (stderr_tx, stderr_rx) = mpsc::channel();
    thread::spawn(move || {
        let _ = stderr_tx.send(read_capped(stderr));
    });

    let pid = child.id();
    let deadline = Instant::now() + Duration::from_secs(timeout_seconds);
    let mut timed_out = false;

    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break Some(status),
            Ok(None) => {
                if Instant::now() >= deadline {
                    timed_out = true;
                    kill_tree(pid);
                    let _ = child.kill();
                    break child.wait().ok();
                }
                thread::sleep(Duration::from_millis(50));
            }
            Err(error) => {
                kill_tree(pid);
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!("Windows could not read the command state: {error}"));
            }
        }
    };

    let (stdout_bytes, stdout_truncated) = receive(stdout_rx);
    let (stderr_bytes, stderr_truncated) = receive(stderr_rx);

    Ok(ShellRunResult {
        shell: shell.to_string(),
        command: command.to_string(),
        exit_code: if timed_out {
            None
        } else {
            status.and_then(|status| status.code())
        },
        stdout: clean_output(&stdout_bytes),
        stderr: clean_output(&stderr_bytes),
        duration_ms: u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX),
        timed_out,
        truncated: stdout_truncated || stderr_truncated,
    })
}

fn receive(receiver: Receiver<(Vec<u8>, bool)>) -> (Vec<u8>, bool) {
    match receiver.recv_timeout(PIPE_DRAIN_TIMEOUT) {
        Ok(value) => value,
        Err(_) => (Vec::new(), true),
    }
}

fn read_capped<R: Read>(mut reader: R) -> (Vec<u8>, bool) {
    let mut output = Vec::new();
    let mut buffer = [0u8; 8_192];
    let mut truncated = false;

    loop {
        match reader.read(&mut buffer) {
            Ok(0) => break,
            Ok(read) => {
                let remaining = MAX_OUTPUT_BYTES.saturating_sub(output.len());
                let take = read.min(remaining);
                output.extend_from_slice(&buffer[..take]);
                if take < read {
                    truncated = true;
                }
            }
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(_) => break,
        }
    }

    (output, truncated)
}

fn clean_output(bytes: &[u8]) -> String {
    let text = String::from_utf8_lossy(bytes);
    ANSI_RE.replace_all(&text, "").to_string()
}

fn kill_tree(pid: u32) {
    let pid = pid.to_string();
    let mut command = Command::new(system_tool("taskkill.exe"));
    command
        .args(["/PID", pid.as_str(), "/T", "/F"])
        .creation_flags(CREATE_NO_WINDOW)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());

    let _ = command.status();
}

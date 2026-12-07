# Block polling helpers for the shell.
#
# Dot-source once per session:
#   . D:\Projects\Minecraft_Ai\scripts\blocks.ps1
#
# Then:
#   Get-Block -X -51 -Y 64 -Z 44
#   Get-Blocks -Kind oak_log -Radius 32
#   Get-Blocks -Kind oak_log -Radius 48 -X -51 -Y 64 -Z 37 | Select-Object x, y, z
#
# Decoding happens in the bot, not here: /blocks answers with registry ids, so
# there is no palette or chunk format to parse on this side and the data is
# always live. The viewer's world_state.js is a rendering snapshot and is two
# seconds stale by design; do not poll it for decisions.

$script:BotApi = 'http://127.0.0.1:8788'

function Get-BotState {
    <#
    .SYNOPSIS
        Current perception snapshot: position, health, food, inventory, nearby.
    .DESCRIPTION
        Throws when the bot process is not answering or is not in a world, so
        callers never read a null position as 0 0 0.
    #>
    try {
        $state = Invoke-RestMethod -Uri "$script:BotApi/state" -TimeoutSec 5
    } catch {
        throw "bot API unreachable at $script:BotApi - is the bot running? ($($_.Exception.Message))"
    }

    if (-not $state.online) {
        throw "bot is not in game - start the server in the Acore panel (it hibernates when idle)"
    }

    $state
}

function Wait-BotOnline {
    <#
    .SYNOPSIS
        Block until the bot reports a game state, or the timeout expires.
    .EXAMPLE
        Wait-BotOnline -TimeoutSeconds 180
    #>
    param([int]$TimeoutSeconds = 120, [int]$IntervalSeconds = 5)

    $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
    while ((Get-Date) -lt $deadline) {
        try {
            return Get-BotState
        } catch {
            Start-Sleep -Seconds $IntervalSeconds
        }
    }

    throw "bot did not come online within $TimeoutSeconds seconds"
}

function Get-Block {
    <#
    .SYNOPSIS
        Registry id of a single block.
    .DESCRIPTION
        Returns $null when the chunk is not loaded. Air is reported as
        'minecraft:air', not as $null.
    #>
    param(
        [Parameter(Mandatory)][int]$X,
        [Parameter(Mandatory)][int]$Y,
        [Parameter(Mandatory)][int]$Z
    )

    $response = Invoke-RestMethod -Uri "$script:BotApi/block?x=$X&y=$Y&z=$Z" -TimeoutSec 10
    $response.id
}
function Get-Blocks {
    <#
    .SYNOPSIS
        Every matching block in a cube around a position.
    .DESCRIPTION
        Defaults to the bot's own position. -Kind takes a registry id with or
        without the minecraft: prefix. Omit it for every non-air block, which on
        surface terrain is mostly dirt and grass.
    .EXAMPLE
        Get-Blocks -Kind oak_log -Radius 32 | Select-Object -First 10
    .EXAMPLE
        (Get-Blocks -Kind oak_log -Radius 48 -X -51 -Y 64 -Z 37).blocks |
            Group-Object x, z |
            Sort-Object Count -Descending |
            Select-Object -First 5
    #>
    param(
        [int]$X,
        [int]$Y,
        [int]$Z,
        [ValidateRange(1, 32)][int]$Radius = 16,
        [string]$Kind
    )

    if (-not $PSBoundParameters.ContainsKey('X')) {
        $state = Get-BotState
        $X = [math]::Floor($state.bot.x)
        $Y = [math]::Floor($state.bot.y)
        $Z = [math]::Floor($state.bot.z)
    }

    $uri = "$script:BotApi/blocks?x=$X&y=$Y&z=$Z&r=$Radius"
    if ($Kind) {
        $uri += "&kind=$([uri]::EscapeDataString($Kind))"
    }

    Invoke-RestMethod -Uri $uri -TimeoutSec 30
}

function Show-Blocks {
    <#
    .SYNOPSIS
        One line per matching block, as "x y z id".
    #>
    param(
        [string]$Kind,
        [int]$Radius = 16,
        [int]$X,
        [int]$Y,
        [int]$Z
    )

    $query = @{ Radius = $Radius }
    if ($Kind) { $query.Kind = $Kind }
    if ($PSBoundParameters.ContainsKey('X')) {
        $query.X = $X
        $query.Y = $Y
        $query.Z = $Z
    }

    (Get-Blocks @query).blocks | ForEach-Object { "$($_.x) $($_.y) $($_.z) $($_.id)" }
}

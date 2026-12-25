$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$ollama = Join-Path $env:LOCALAPPDATA 'Programs\Ollama\ollama.exe'
$ffmpegDir = Join-Path $env:LOCALAPPDATA 'Microsoft\WinGet\Links'
$docling = Join-Path $root '.venv\Scripts\docling.exe'
$models = Join-Path $root 'data\models\docling'

foreach ($required in @($ollama, (Join-Path $ffmpegDir 'ffmpeg.exe'), (Join-Path $ffmpegDir 'ffprobe.exe'), $docling, $models)) {
    if (-not (Test-Path -LiteralPath $required)) {
        throw "Componente não encontrado: $required"
    }
}

$listener = Get-NetTCPConnection -LocalPort 11435 -State Listen -ErrorAction SilentlyContinue
if ($listener) {
    throw 'A porta local 11435 já está em uso. Não foi iniciada outra instância do Ollama.'
}

$env:OLLAMA_HOST = '127.0.0.1:11435'
$env:OLLAMA_NO_CLOUD = '1'
$env:CODELORE_OLLAMA_PORT = '11435'
$env:CODELORE_AI_ENABLED = '1'
$env:CODELORE_AI_UNISOLATED_ACKNOWLEDGED = '1'
$env:CODELORE_DOCLING_EXE = $docling
$env:CODELORE_DOCLING_MODELS = $models
$env:PATH = "$ffmpegDir;$env:PATH"

$service = $null
try {
    $service = Start-Process -FilePath $ollama -ArgumentList 'serve' -PassThru -WindowStyle Hidden
    $ready = $false
    for ($i = 0; $i -lt 60; $i++) {
        Start-Sleep -Milliseconds 500
        $service.Refresh()
        if ($service.HasExited) { throw 'O Ollama encerrou antes de ficar disponível.' }
        $bound = Get-NetTCPConnection -LocalAddress '127.0.0.1' -LocalPort 11435 -State Listen -ErrorAction SilentlyContinue |
            Where-Object { $_.OwningProcess -eq $service.Id }
        if ($bound) {
            try {
                $response = Invoke-RestMethod -Uri 'http://127.0.0.1:11435/api/version' -TimeoutSec 2
                if ($response.version) { $ready = $true; break }
            } catch {}
        }
    }
    if (-not $ready) { throw 'O Ollama não respondeu na porta 11435 dentro do prazo.' }
    Write-Host 'POC local sem isolamento de rede. Não use dados sensíveis sem aprovação.'
    $appPort = if ($env:PORT) { $env:PORT } else { '4173' }
    Write-Host "Abra http://127.0.0.1:$appPort. Para encerrar, pressione Ctrl+C."
    & node (Join-Path $root 'server.js')
    if ($LASTEXITCODE -ne 0) { throw "O servidor terminou com código $LASTEXITCODE." }
} finally {
    if ($service) {
        $service.Refresh()
        if (-not $service.HasExited) { Stop-Process -Id $service.Id }
    }
}

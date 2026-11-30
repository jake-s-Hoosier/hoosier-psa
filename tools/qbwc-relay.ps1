<#
  Hoosier PSA - QuickBooks Web Connector relay (TEST).

  The QuickBooks Web Connector only accepts a plain http address when it is on the same computer; across the
  network it demands https with a trusted certificate. This tiny relay runs on the QuickBooks server, listens on
  http://localhost:8085/qbwc (which the Web Connector accepts) and passes each call to the PSA unchanged.

  Run it in a PowerShell window on the QuickBooks server and leave the window open:
      powershell -ExecutionPolicy Bypass -File qbwc-relay.ps1 -Target http://172.28.64.23:4000/qbwc
  It holds no passwords and keeps nothing; it only forwards.
#>
param(
  [string]$Target = "http://172.28.64.23:4000/qbwc",
  [int]$Port = 8085
)
$listener = New-Object System.Net.HttpListener
$listener.Prefixes.Add("http://localhost:$Port/")
$listener.Start()
Write-Host "Relay listening on http://localhost:$Port/qbwc and forwarding to $Target (Ctrl+C to stop)"
try {
  while ($listener.IsListening) {
    $ctx = $listener.GetContext()
    try {
      $ms = New-Object System.IO.MemoryStream
      $ctx.Request.InputStream.CopyTo($ms)
      $headers = @{}
      if ($ctx.Request.Headers["SOAPAction"]) { $headers["SOAPAction"] = $ctx.Request.Headers["SOAPAction"] }
      $resp = Invoke-WebRequest -Uri $Target -Method Post -Body $ms.ToArray() -ContentType "text/xml; charset=utf-8" `
        -Headers $headers -UseBasicParsing -TimeoutSec 120
      $bytes = [System.Text.Encoding]::UTF8.GetBytes($resp.Content)
      $ctx.Response.StatusCode = 200
      $ctx.Response.ContentType = "text/xml; charset=utf-8"
      $ctx.Response.OutputStream.Write($bytes, 0, $bytes.Length)
    } catch {
      Write-Host ("{0} forward failed: {1}" -f (Get-Date -Format s), $_.Exception.Message)
      $ctx.Response.StatusCode = 502
    } finally {
      $ctx.Response.Close()
    }
  }
} finally { $listener.Stop() }

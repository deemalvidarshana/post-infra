# Requires prebuilt API projects and a disposable local Postgres instance on 127.0.0.1:3192 with tenant_harness role. Run from the repository root. Do not point this at a shared database.
$ErrorActionPreference='Stop'
$root=(Get-Location).Path
$temp=Join-Path $root '.tmp-smoke'
$fixture=[Guid]::NewGuid().ToString('N').Substring(0,10)
$env:ASPNETCORE_ENVIRONMENT='Testing'
$env:ASPNETCORE_URLS='http://127.0.0.1:3193'
$env:ConnectionStrings__DefaultConnection="Host=127.0.0.1;Port=3192;Username=tenant_harness;Database=tenant_identity_$fixture"
$env:Jwt__Key=[Convert]::ToBase64String([Security.Cryptography.RandomNumberGenerator]::GetBytes(72))
$env:Jwt__Issuer='PostInfraLocalSmoke'
$env:Jwt__Audience='PostInfraLocalSmoke'
function StartFixture($service,$prefix) {
 $dir=Join-Path $root "backend\Services\$service"
 $dll=Join-Path $dir "bin\Debug\net10.0\$service.dll"
 Start-Process -FilePath 'dotnet.exe' -ArgumentList ('"'+$dll+'"') -WorkingDirectory $dir -WindowStyle Hidden -RedirectStandardOutput (Join-Path $temp "$prefix-out.log") -RedirectStandardError (Join-Path $temp "$prefix-err.log") -PassThru
}
function Req($method,$url,$headers,$payload) {
 $params=@{Uri=$url;Method=$method;Headers=$headers;SkipHttpErrorCheck=$true;TimeoutSec=4}
 if ($null -ne $payload) { $params.ContentType='application/json'; $params.Body=ConvertTo-Json -InputObject $payload -Depth 8 -Compress }
 Invoke-WebRequest @params
}
function WaitLocal($uri) {
 for($i=0;$i -lt 26;$i++){
  try { $null=Req 'GET' $uri @{} $null; return } catch { Start-Sleep -Milliseconds 250 }
 }
 throw "Local test service did not start: $uri"
}
function Expect($r,$code,$step) {
 if ($r.StatusCode -ne $code) { throw "$step expected $code, got $($r.StatusCode)." }
}
$identity=StartFixture 'Identity.API' 'identity-test'
$sm=$null
try {
 $auth='http://127.0.0.1:3193/api/auth'
 WaitLocal "$auth/session"
 $tokens=@()
 foreach($n in @(1,2)){
  $pass='Local-'+[Guid]::NewGuid().ToString('N')+'!7z'
  Expect (Req 'POST' "$auth/register" @{} @{email="fixture-$n@example.test";password=$pass;fullName="Fixture $n"}) 200 'Fixture signup'
  $login=Req 'POST' "$auth/login" @{} @{email="fixture-$n@example.test";password=$pass}
  Expect $login 200 'Fixture login'
  $tokens+=(ConvertFrom-Json $login.Content).token
 }
 $a=@{Authorization="Bearer $($tokens[0])"}; $b=@{Authorization="Bearer $($tokens[1])"}
 $session=Req 'GET' "$auth/session" $a $null
 Expect $session 200 'Verified Identity session'
 $account=(ConvertFrom-Json $session.Content).accountId
 if (!$account) {throw 'Missing verified account ID'}
 $env:ASPNETCORE_URLS='http://127.0.0.1:3194'
 $env:ConnectionStrings__DefaultConnection="Host=127.0.0.1;Port=3192;Username=tenant_harness;Database=tenant_smapi_$fixture"
 $env:LocalStorage__RootPath=Join-Path $temp "tenant-media-$fixture"
 $env:TenantIsolation__Enabled='true'
 $env:TenantIsolation__IdentityOrigin='http://127.0.0.1:3193/'
 $env:TenantIsolation__LegacyAccountId=$account
 $env:TenantIsolation__LegacyOwnerIds__0='legacy-fixture'
 $env:FacebookNativeScheduling__WorkerEnabled='false'
 New-Item -ItemType Directory -Force $env:LocalStorage__RootPath | Out-Null
 $sm=StartFixture 'Smapi.API' 'smapi-test'
 $u='http://127.0.0.1:3194/api'
 WaitLocal "$u/Pages/facebook"
 Expect (Req 'GET' "$u/Pages/facebook" @{} $null) 401 'No session'
 Expect (Req 'POST' "$u/Pages/facebook/connect" $a @{userId='legacy-fixture';pageId='page-a';pageName='Fixture Page A';accessToken='fixture-only-a'}) 200 'Connect A'
 Expect (Req 'POST' "$u/Pages/facebook/connect" $b @{userId='legacy-fixture';pageId='page-b';pageName='Fixture Page B';accessToken='fixture-only-b'}) 200 'Connect B'
 $pa=Req 'GET' "$u/Pages/facebook" $a $null
 $pb=Req 'GET' "$u/Pages/facebook" $b $null
 Expect $pa 200 'List A'; Expect $pb 200 'List B'
 $alist=@(ConvertFrom-Json $pa.Content); $blist=@(ConvertFrom-Json $pb.Content)
 if($alist.Count -ne 1 -or $blist.Count -ne 1 -or $alist[0].pageId -ne 'page-a' -or $blist[0].pageId -ne 'page-b') {throw 'Page account isolation did not hold'}
 Expect (Req 'GET' "$u/Pages/facebook/by-page/page-a" $b $null) 404 'Read another account Page'
 Expect (Req 'GET' "$u/FacebookReelUploads/legacy-fixture?pageId=page-a" $b $null) 200 'Queue read scoped'
 Expect (Req 'PUT' "$u/Settings/apify" $a @{apiToken='fixture-provider-a'}) 200 'Save provider A'
 Expect (Req 'PUT' "$u/Settings/apify" $b @{apiToken='fixture-provider-b'}) 200 'Save provider B'
 $bSettings=Req 'GET' "$u/Settings/apify" $b $null
 Expect $bSettings 200 'Get provider B'
 if($bSettings.Content.Contains('fixture-provider-a')) {throw 'Returned other account provider'}
 Expect (Req 'GET' "$u/Backup/download" $b $null) 403 'Deny host-wide export'
 Expect (Req 'GET' "$u/StorageBrowser" $b $null) 200 'New account storage'
 $foreign=Join-Path $env:LocalStorage__RootPath 'legacy-fixture'
 New-Item -ItemType Directory -Force $foreign | Out-Null
 Set-Content -LiteralPath (Join-Path $foreign 'fixture.mp4') -Value 'fake-video-for-test'
 Expect (Req 'GET' "$u/FacebookS3Uploads/local/legacy-fixture/fixture.mp4" $b $null) 404 'Deny other account media'
 Expect (Req 'GET' "$u/FacebookS3Uploads/local/legacy-fixture/fixture.mp4" $a $null) 200 'Legacy owner media'
 Write-Output 'HTTP and PostgreSQL smoke passed: separate sign-ins, Pages, queue, providers, storage, and export guard.'
} finally {
 if ($sm -and !$sm.HasExited) { Stop-Process -Id $sm.Id }
 if (!$identity.HasExited) { Stop-Process -Id $identity.Id }
}
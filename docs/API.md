# 本地 API

默认地址为 `http://127.0.0.1:4617`。以下路径均相对于 `/api`。写入需使用 `Content-Type: application/json`，无参数操作发送 `{}`。请求体最多 1,100,000 字节。错误响应为含 `error` 字段的 JSON。浏览器只允许控制台同源访问。

## 提交与取回

在第一次使用 `--demo` 的数据库里，示例工作流 1 对应接口耗时分析。以下 PowerShell 代码可以直接运行。

```powershell
$base = "http://127.0.0.1:4617/api"
$headers = @{ "Idempotency-Key" = "api-example-01" }
$flow = Invoke-RestMethod "$base/flows/1"
$body = @{ flowId = $flow.id; version = $flow.version; priority = 5 } | ConvertTo-Json
$job = Invoke-RestMethod -Uri "$base/runs" -Method Post -ContentType "application/json" -Body $body -Headers $headers
$deadline = (Get-Date).AddMinutes(2)
do {
    Start-Sleep -Milliseconds 500
    $detail = Invoke-RestMethod "$base/runs/$($job.id)"
} while ($detail.run.status -in @("queued","running") -and (Get-Date) -lt $deadline)
if ($detail.run.status -eq "succeeded") {
    Invoke-RestMethod "$base/runs/$($job.id)/results/sorted?format=json"
} else {
    $detail.events | Select-Object -First 5
}
```

`Idempotency-Key` 可省略，允许 1 至 120 个 ASCII 字母、数字及 `_ . : / -`。第一次提交返回 HTTP 201 及 `{"id":4,"duplicate":false}` 这样的对象。重复请求返回 HTTP 200、同一编号与 `duplicate=true`。

## 路由

| 方法与路径 | 请求、返回或约束 |
| --- | --- |
| `GET /overview?q=&status=&page=1` | 工作流、计划、全局状态、工作进程、运行列表。每页 12 条，可按工作流名称或运行编号查询 |
| `GET /events` | 服务器发送事件，数据为递增序号。新连接立即收到当前序号，变更后重新查询对应资源 |
| `GET /flows/:id?version=1` | 不传版本时返回当前修订。数据在 `flow.rows`，节点在 `flow.steps` |
| `POST /flows` | `{"flow": ...}`，完整定义参见 [ci-workflow.json](../examples/ci-workflow.json) |
| `PUT /flows/:id` | `{"version":1,"flow": ...}`，版本过期返回 409 |
| `PATCH /flows/:id` | `{"archived":true}`，还原传 false |
| `POST /runs` | `{"flowId":1,"version":1,"priority":5,"delaySeconds":0}`，优先级 0 到 9，延迟 0 到 604800 秒 |
| `GET /runs/:id` | `run`、`jobs` 和最多 500 条倒序 `events` |
| `POST /runs/:id/pause`、`resume`、`cancel` | 操作路径最后一段替换为相应动作，发送空对象 |
| `POST /runs/:id/retry` | 仅限已失败运行。`{"bypass":true}` 让本轮续跑跳过注入故障 |
| `GET /runs/:id/results/:step` | 默认预览最多 100 行，传 `?format=csv` 或 `?format=json` 下载完整输出 |
| `GET /runs/:id/peers` | 同工作流最近 50 条其他成功记录 |
| `GET /runs/:id/compare/:baseline/:step?key=case_id` | 比较两次运行的同一节点。默认按行号对齐，唯一列必须在两边都非空且无重复 |
| `PATCH /settings` | `{"paused":false,"concurrency":3}`，可只发一个字段。并发范围 1 到 8 |
| `POST /schedules` | `{"flowId":1,"version":1,"seconds":300,"priority":5}`，周期范围 30 到 604800 秒 |
| `POST /schedules/:id/pause`、`resume`、`delete` | 发送空对象。删除计划保留其历史运行 |

## 工作流定义

节点 `id` 长 1 到 32 个字符，以英文字母开头，可含数字、下划线和连字符。`deps` 存放上游 ID。`config` 中的值为字符串。执行参数为整数毫秒或次数。

| type | config | 上游数 |
| --- | --- | --- |
| input | 空对象 | 0 |
| filter | field、op、value。op 可为 eq、ne、contains、exists、gt、gte、lt、lte。exists 不需要 value | 1 |
| trim、pass | 空对象 | 1 |
| distinct | field | 1 |
| group | field、op、measure。op 可为 count、sum、mean、min、max。count 不需要 measure | 1 |
| sort | field、order，支持 asc 和 desc | 1 |
| limit | limit，字符串形式的整数 | 1 |
| merge | 空对象 | 至少 2 |

每个节点还需要 `delay`（0–60000）、`timeout`（100–120000）、`backoff`（100–60000）、`retries`（0–5）、`failFirst`（0–6）。超时从领取时开始，包含线程启动和模拟等待。首次配置推荐从控制台导出已有工作流再修改。

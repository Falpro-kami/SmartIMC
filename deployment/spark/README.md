# 智慧 IMC 的 Spark 服务

云函数通过 Tailscale Funnel 的 HTTPS 域名访问 Spark。Funnel 仅转发到本机 11435。Ollama、打印服务和打印机均不应直接开放公网端口。两个云函数各自打包 spark-http.js，变动时请同步修改。域名解析优先与已有的两个公网入口竞争 TLS 握手，始终校验域名和证书。入口失效时应更新两处配置。

## 服务位置

- 现有 spark-chat.service 使用 /opt/spark-chat/server.py，保留原有 public 目录、Python 虚拟环境及 access.json 凭据。模型为 qwen3:8b。imcAssistant 使用 IMC_CHAT_PROVIDER=spark 和 SPARK_API_KEY。视觉与图谱继续使用 DEEPSEEK_API_KEY。
- /opt/imc-print 下放置 bridge.py 和 convert.py。/etc/systemd/system/imc-print.service 复用 Spark Chat 的 aiohttp 虚拟环境，转换使用系统 Python、Pillow、LibreOffice 和 pdfinfo。需要 Linux Landlock ABI 4 或更新版本、CUPS 和 ipptool。
- 打印凭据为独立生成的 32 字节随机数的 64 位小写十六进制文本。服务端放在仅 root 可读的 /etc/spark-chat/print.key，云函数 mobileUpload 的 SPARK_PRINT_KEY 保存同一文本。不要把任何凭据写入小程序、备份包或仓库。
- 若设备地址变更，同步调整 bridge.py 的 DEVICE 与单元 IPAddressAllow。核实实体机 UUID 和 CUPS 队列后再启用。更换单元后执行 systemctl daemon-reload，并确保 tailscaled、spark-chat、imc-print 和 CUPS 可随系统启动。

## 验收和数据边界

运行状态探针只读 IPP 属性和 CUPS 队列。云端运维调用 printerCheck 使用毫秒时间戳 time 和对 printerCheck:加该时间戳的 HMAC-SHA256 十六进制签名 signature，仅允许查询状态。sparkCheck 使用推理密钥和同名签名规则验证工具及流式回复。两项操作均不读写团队业务记录。

文件打印仅允许在组成员使用。分片按成员与系统重置代次隔离，暂存至私有目录，确认前不入队。转换后的文件最多保留约 15 分钟，提交后删除工作副本。队列按 CUPS 自身策略保存记录。手机网页中转由原 mobileUploads 清理流程回收。无需新增持久化集合、备份项、待办或邮件。打印回执只表示队列接收。遇到结果不明应先核对设备，禁止自动重发。

更新公告沿用 teamAnnouncements 和 teamMessages，发布时在 updatePending 保存当时的全部在组成员，确认从数组移除本人。普通公告与旧备份没有该字段，不触发弹窗。编辑保留确认进度，撤下停止弹窗。公告投递沿用原消息及邮件范围，领导也可看到更新弹窗。按现有备份恢复规则保留整条公告并抑制历史邮件重发。两条新增导览均由 practice 的隔离示例驱动。

# testagent 内网部署包

## 包内容

- `docker-compose.yml`：app + db 编排
- `.env`：已配置 `EVAL_IMAGE_TAG=release-20261225`，并保留本机已有的 API_TOKEN / LLM judge 配置
- `.env.example`：配置模板

镜像单独在 `testagent-images-20261209.tar.gz`，包含：

- `testagent-app:release-20261225`
- `postgres:17-alpine`

架构：linux/amd64。云端如果是 arm64，需要重新构建镜像。

## 部署

```bash
# 1. 导入镜像
docker load -i testagent-images-20261209.tar.gz

# 2. 进入本目录，启动
docker compose up -d

# 3. 健康检查
curl http://127.0.0.1:35100/api/health
```

## 说明

- `.env` 内含 `JUDGE_API_KEY`，不要提交到 git 或外发。
- 数据库数据在 compose 的 `pgdata` 命名卷，重建容器不丢数据。
- 首次启动默认 `AUTO_MIGRATE=true`、`SEED_DEMO_DATA=true`；生产可按需调整。
- 对外暴露前确认 `API_TOKEN` 已设置。

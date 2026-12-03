## 系统功能
# 用户
支持登录, 登出, 修改个人信息, 注册, 查询个人信息; 

# 项目
支持创建, 删除, 修改, 查询项目, 获取项目列表, 添加项目描述; 

# 任务
支持创建, 删除, 修改, 查询任务, 
可以设置截止日期
包含优先级: low、medium、high、urgent;
状态: 待处理(pending)、进行中(in_progress)、已完成(completed)、已取消(canceled);

## 实体属性
User: id(PK), name, account, password_hash, role, auth_version, created_at, updated_at;
Project:id(PK), user_id(FK), name, description, created_at, updated_at; 
Task:id(PK), project_id(FK), name, description, deadline, priority, status, created_at, updated_at;

## 业务规则
# 用户
用户名必须唯一。
密码只能存储哈希值，不能存储明文。
登录成功后返回 JWT（JSON Web Token）。
受保护接口必须验证 JWT。
修改密码需要验证旧密码。
用户不能通过修改请求中的 ID 来访问其他用户的信息。

# 项目
必须登录才能访问项目接口。
创建项目时，user_id 从验证后的 JWT 身份信息获取，不能由客户端指定。
用户只能查看、修改、删除自己的项目。
项目名称不能为空。
删除包含任务的项目时，默认拒绝并返回 409 Conflict。
如果用户显式指定 ?cascade=true，则允许删除项目及其所有任务，删除操作必须保证原子性。

# 任务
只有项目所有者能够操作该项目下的任务。
任务必须属于一个存在且有权访问的项目。
创建任务时不允许客户端指定任务 ID、创建时间等服务端字段。
更新时必须验证状态、优先级是否合法。
截止日期使用统一的 ISO 8601 日期时间格式。

## 数据库初始化与迁移

### 常用数据库脚本
- `npm run db:init`: 执行 `scripts/schema.sql` 初始化全新数据库表结构（基于 `CREATE TABLE IF NOT EXISTS`，不会修改已存在的表结构）。
- `npm run db:migrate`: 按文件名顺序执行 `scripts/migrations/*.sql`，用于存量数据库的增量表结构升级（不会清空现有数据）。
- `npm run db:seed`: 执行 `scripts/seed.sql` 导入示例数据。
- `npm run db:reset`: 删除并重建全部数据表（会清空全部现有数据，仅限本地开发环境使用）。

### 迁移文件列表
- `scripts/migrations/001_add_user_auth_version.sql`: 为存量 `user` 表新增 `auth_version` 字段（`INT UNSIGNED NOT NULL DEFAULT 1`），用于修改密码后使旧会话失效。该脚本支持幂等重复执行，若列已存在则自动跳过。

### 迁移执行方式

#### 方式一：通过 Node 迁移脚本执行（推荐）

本地直接执行（自动读取 `.env` 中的 `DB_HOST`、`DB_PORT`、`DB_USER`、`DB_PASSWORD`、`DB_NAME`）：

```bash
# 执行 scripts/migrations 下的全部迁移脚本
npm run db:migrate

# 仅执行指定的单个迁移脚本
npm run db:migrate -- 001_add_user_auth_version.sql
```

通过 Docker `app` 容器执行：

```bash
docker compose exec app npm run db:migrate
```

#### 方式二：直接执行独立 SQL 迁移文件

通过 Docker `mysql` 容器执行（将 `<DB_PASSWORD>` 与 `<DB_NAME>` 替换为 `.env` 中的实际配置）：

PowerShell 7 (Windows):
```powershell
Get-Content -Raw -Encoding utf8 .\scripts\migrations\001_add_user_auth_version.sql | docker compose exec -T mysql mysql --default-character-set=utf8mb4 -uroot -p<DB_PASSWORD> <DB_NAME>
```

Bash (Linux / macOS):
```bash
docker compose exec -T mysql mysql --default-character-set=utf8mb4 -uroot -p"$DB_PASSWORD" "$DB_NAME" < scripts/migrations/001_add_user_auth_version.sql
```

通过本地 `mysql` 客户端执行（宿主机映射端口默认参考 `.env.example` 中的 `3307`）：

PowerShell 7 (Windows):
```powershell
Get-Content -Raw -Encoding utf8 .\scripts\migrations\001_add_user_auth_version.sql | mysql --default-character-set=utf8mb4 -h 127.0.0.1 -P 3307 -u root -p<DB_PASSWORD> <DB_NAME>
```

Bash (Linux / macOS):
```bash
mysql --default-character-set=utf8mb4 -h 127.0.0.1 -P 3307 -u root -p"$DB_PASSWORD" "$DB_NAME" < scripts/migrations/001_add_user_auth_version.sql
```

### 执行后验证与注意事项
- 执行前请确保目标数据库已通过 `npm run db:init` 创建基础表结构，生产环境执行 DDL 前建议先做好数据库备份。
- 迁移完成后可执行以下 SQL 检查字段是否生效：

```sql
SHOW COLUMNS FROM `user` LIKE 'auth_version';
```
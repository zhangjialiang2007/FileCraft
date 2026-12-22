# workbench-runtime Specification Delta

## ADDED Requirements

### Requirement: 智能体解析活动可追溯

任务 SHALL 保存资料来源摘要、受约束计划摘要、案例命中信息、隔离验证结果和诊断修订记录。现有任务读取接口 SHALL 返回这些有限追溯信息；不得返回密钥或未经验证的可执行产物。

#### Scenario: 读取智能体处理任务

- **WHEN** 用户读取已完成或失败的任务
- **THEN** 响应包含足以解释资料、计划、复验和修复过程的追溯记录
- **AND** 不包含凭据或未验证代码

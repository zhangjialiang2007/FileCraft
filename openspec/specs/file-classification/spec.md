# file-classification Specification

## Purpose

接收任意输入文件并对其进行分类，判定其属于通用渲染文件、行业特定文件还是未知文件，为后续流水线的路由提供可测试、可解释的依据。

## Requirements

### Requirement: 接收任意文件输入
系统 SHALL 接受用户提交的文件作为输入，并从中获取可用于判定的元数据，至少包括文件后缀名、MIME 类型与文件内容本身。

#### Scenario: 提交一个带后缀的文件
- **WHEN** 用户提交一个名为 `model.gltf` 的文件
- **THEN** 系统记录其后缀名为 `gltf`、MIME 类型与原始内容，并进入分类步骤

#### Scenario: 提交一个无后缀的文件
- **WHEN** 用户提交一个没有后缀名的文件
- **THEN** 系统 SHALL 依据内容特征（magic bytes / 特征串）进行判定，而不得仅因缺少后缀而直接判定为未知并终止

### Requirement: 判定文件类别
系统 SHALL 将文件判定为以下三类之一：通用渲染文件（common-render）、行业特定文件（industry-specific）、未知文件（unknown），并为判定结果给出置信度与理由。

#### Scenario: 通用渲染格式
- **WHEN** 输入文件为 `gltf`、`glb`、`fbx`、`obj` 或 `stl` 之一
- **THEN** 系统 SHALL 将其判定为 `common-render`，并提供不低于设定阈值的置信度

#### Scenario: 行业特定格式
- **WHEN** 输入文件的后缀或内容特征命中已注册的行业格式规则（如 `.ifc`、`.las`、`.shp`）
- **THEN** 系统 SHALL 将其判定为 `industry-specific`，并给出所命中的行业名称

#### Scenario: 无法判定
- **WHEN** 后缀、MIME 与内容特征均不足以判定文件类别
- **THEN** 系统 SHALL 将其判定为 `unknown`，并在结果中标注低置信度与判定失败原因

### Requirement: 按类别路由
系统 SHALL 依据分类结果路由到不同的后续路径：`common-render` 直接进入解析，`industry-specific` 与 `unknown` 进入行业识别节点。

#### Scenario: 通用文件直接解析
- **WHEN** 分类结果为 `common-render`
- **THEN** 系统 SHALL 跳过行业识别节点，直接将文件送入解析节点

#### Scenario: 非通用文件进入行业识别
- **WHEN** 分类结果为 `industry-specific` 或 `unknown`
- **THEN** 系统 SHALL 将文件送入行业识别节点，并携带分类结论作为上下文

### Requirement: 分类结果可解释
系统 SHALL 在分类结果中保留判定依据（命中的后缀、MIME、内容特征或模型推理理由），以便用户审计与人工修正。

#### Scenario: 查看判定依据
- **WHEN** 用户查看某文件的分类结果
- **THEN** 系统 SHALL 展示判定类别、置信度、命中依据与文字理由

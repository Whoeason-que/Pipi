//! MCP 的 wire 形状：只放宿主需要的子集（tools），对未知内容类型保持宽容 ——
//! 服务器实现参差，一个不认识的内容块不该让整次调用失败。

use rmcp::model::{ContentBlock, ResourceContents, ServerPeerInfo, Tool};
use serde::{Deserialize, Serialize};
use serde_json::Value;

/// 低于这个版本的服务器不支持 `tools` 的当前形状，握手直接失败。
pub(crate) const MIN_PROTOCOL_VERSION: &str = "2024-11-05";

/// 服务器返回的一个工具。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpToolDef {
    pub name: String,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub description: Option<String>,
    /// 已经是 JSON Schema，宿主可以直接当工具参数 schema 用。
    #[serde(default = "object_schema")]
    pub input_schema: Value,
}

fn object_schema() -> Value {
    serde_json::json!({ "type": "object", "properties": {} })
}

/// 一次 `tools/call` 的结果。
#[derive(Debug, Clone, Default)]
pub struct CallToolResult {
    pub content: Vec<ContentPart>,
    /// 服务器声明的结构化结果（我们有 tool result 的 `details` 可放）。
    pub structured: Option<Value>,
    /// 服务器自报的失败：工具跑了但业务失败，应当作为错误结果交给模型。
    pub is_error: bool,
}

/// 结果内容块。只区分模型能消费的几种；不认识的原样保留给宿主决定怎么展示。
#[derive(Debug, Clone)]
pub enum ContentPart {
    Text(String),
    Image { data: String, mime_type: String },
    ResourceText { uri: String, text: String },
    Other(Value),
}

/// `initialize` 握手里服务器自报的身份。
#[derive(Debug, Clone, Default)]
pub struct ServerInfo {
    pub name: Option<String>,
    pub version: Option<String>,
    pub protocol_version: String,
}

pub(crate) fn map_server_info(info: &ServerPeerInfo) -> ServerInfo {
    ServerInfo {
        name: info.server_info.as_ref().map(|server| server.name.clone()),
        version: info
            .server_info
            .as_ref()
            .map(|server| server.version.clone()),
        protocol_version: info.protocol_version.to_string(),
    }
}

pub(crate) fn map_tool(tool: Tool) -> McpToolDef {
    McpToolDef {
        name: tool.name.into_owned(),
        title: tool.title,
        description: tool.description.map(|description| description.into_owned()),
        input_schema: Value::Object((*tool.input_schema).clone()),
    }
}

pub(crate) fn map_call_result(result: rmcp::model::CallToolResult) -> CallToolResult {
    CallToolResult {
        content: result.content.into_iter().map(map_content).collect(),
        structured: result.structured_content,
        is_error: result.is_error.unwrap_or(false),
    }
}

fn map_content(block: ContentBlock) -> ContentPart {
    match &block {
        ContentBlock::Text(text) => ContentPart::Text(text.text.clone()),
        ContentBlock::Image(image) => ContentPart::Image {
            data: image.data.clone(),
            mime_type: image.mime_type.clone(),
        },
        ContentBlock::Resource(resource) => match &resource.resource {
            ResourceContents::TextResourceContents { uri, text, .. } => ContentPart::ResourceText {
                uri: uri.clone(),
                text: text.clone(),
            },
            // 二进制 resource（base64 blob）先原样交给宿主，不在这里猜怎么展示。
            _ => ContentPart::Other(serde_json::to_value(&block).unwrap_or(Value::Null)),
        },
        _ => ContentPart::Other(serde_json::to_value(&block).unwrap_or(Value::Null)),
    }
}

pub mod directive_tools;
pub mod protocol;
pub mod provider_injection;
pub mod server;
pub mod socket;

pub use server::run_gate_mcp_command_from_process;

#[cfg(test)]
mod gate_mcp_blocking_tests;
#[cfg(test)]
mod gate_mcp_directive_tests;
#[cfg(test)]
mod gate_mcp_protocol_edge_tests;
#[cfg(test)]
mod gate_mcp_tests;
#[cfg(test)]
mod provider_injection_edge_tests;
#[cfg(test)]
mod provider_injection_tests;
#[cfg(test)]
mod socket_rebind_tests;

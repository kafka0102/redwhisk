use super::async_archive::rollback_staged_or_temp_archive;
use super::log_path::IssueSessionArchive;

/// RAII 归档回滚守卫：事务提交前任意早退路径自动回收临时或 staged 归档。
pub(crate) struct ArchiveRollbackGuard {
    archive: Option<IssueSessionArchive>,
}

impl ArchiveRollbackGuard {
    pub(crate) fn new(archive: Option<IssueSessionArchive>) -> Self {
        Self { archive }
    }

    pub(crate) fn as_ref(&self) -> Option<&IssueSessionArchive> {
        self.archive.as_ref()
    }

    pub(crate) fn replace(&mut self, next: Option<IssueSessionArchive>) {
        if let Some(previous) = self.archive.take() {
            rollback_staged_or_temp_archive(&previous);
        }
        self.archive = next;
    }

    pub(crate) fn defuse(mut self) -> Option<IssueSessionArchive> {
        self.archive.take()
    }
}

impl Drop for ArchiveRollbackGuard {
    fn drop(&mut self) {
        if let Some(archive) = self.archive.take() {
            rollback_staged_or_temp_archive(&archive);
        }
    }
}

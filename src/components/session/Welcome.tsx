import { appendDraftText, getDraftKey } from '../../services/chat/drafts.js'
import { projectCore, useProjectWorkspace } from '../../services/project/workspace.js'
import { useSettings } from '../../services/settings.js'
import { V2Icon } from '../base/v2Icons.js'
import { MascotIllustration } from '../brand/Mascot.js'
import {
  openImageModal,
  openLibraryPage,
  openProjectPage,
  openToolsModal,
} from '../modals/workspaceModalsState.js'
import styles from './Welcome.module.css'

export const Welcome = () => {
  const zh = useSettings((state) => state.locale === 'zh-CN')
  const activeProjectId = useProjectWorkspace((state) => state.activeProjectId)
  const assets = useProjectWorkspace((state) => state.assets)
  const revision = useProjectWorkspace((state) => state.revision)
  void revision

  const project = activeProjectId ? projectCore.getProject(activeProjectId) : null
  const projectFileCount = project ? assets.filter((a) => a.projectId === project.id).length : 0

  return (
    <div className={styles.scroller}>
      <div className={styles.emptyStudio}>
        <div className={styles.copy}>
          <span className={styles.paw} aria-hidden="true" />
          <h1 className={styles.heading}>
            {project
              ? zh
                ? `在「${project.name}」中开始研究`
                : `Research in "${project.name}"`
              : zh
                ? '想研究什么？'
                : 'What would you like to research?'}
          </h1>
          <p className={styles.sub}>
            {project
              ? zh
                ? '已自动加载本项目说明、项目记忆与已解析资料，不与其他项目串味。'
                : 'Project instructions, memories, and parsed files are loaded in isolation.'
              : zh
                ? '当前为自由独立对话，仅使用全局记忆；聊深后可随时一键移入任意项目。'
                : 'Standalone conversation using global memory only. Move into a project anytime.'}
          </p>
          <div className={styles.starterRow}>
            <button type="button" className={styles.starterBtn} onClick={openLibraryPage}>
              <V2Icon name="clip" size={14} className={styles.starterIcon} />
              <span>
                {project && projectFileCount > 0
                  ? zh
                    ? `附加项目资料（${projectFileCount} 份可用）`
                    : `Attach project files (${projectFileCount})`
                  : zh
                    ? '从素材库引用资料'
                    : 'Browse library files'}
              </span>
            </button>
            <button
              type="button"
              className={styles.starterBtn}
              onClick={() =>
                appendDraftText(
                  getDraftKey(null, activeProjectId),
                  zh
                    ? '帮我梳理论文的核心研究问题、方法创新与实验对比结论。'
                    : 'Summarize the core research question, methodology, and key evaluation trade-offs.'
                )
              }
            >
              <V2Icon name="spark" size={14} className={styles.starterIcon} />
              <span>{zh ? '精读论文与实验权衡' : 'Analyze paper & trade-offs'}</span>
            </button>
            {project ? (
              <button
                type="button"
                className={styles.starterBtn}
                onClick={() => openProjectPage(project.id)}
              >
                <V2Icon name="settings" size={14} className={styles.starterIcon} />
                <span>{zh ? '项目说明与资料' : 'Project settings'}</span>
              </button>
            ) : (
              <button type="button" className={styles.starterBtn} onClick={openImageModal}>
                <V2Icon name="image" size={14} className={styles.starterIcon} />
                <span>{zh ? '图像生成工作室' : 'Image Studio'}</span>
              </button>
            )}
            <button type="button" className={styles.starterBtn} onClick={openToolsModal}>
              <V2Icon name="plug" size={14} className={styles.starterIcon} />
              <span>{zh ? '文档与 MCP 工具' : 'Docs & MCP'}</span>
            </button>
          </div>
        </div>
        <div className={styles.art}>
          <MascotIllustration />
        </div>
      </div>
    </div>
  )
}

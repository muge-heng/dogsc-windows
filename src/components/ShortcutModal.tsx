import React from 'react';
import { IconClose } from './Icons';

interface ShortcutModalProps {
  onClose: () => void;
}

const SHORTCUT_GROUPS: { title: string; items: { keys: string; desc: string }[] }[] = [
  {
    title: '播放与导航',
    items: [
      { keys: 'Space', desc: '播放 / 暂停预览' },
      { keys: 'Left / Right', desc: '播放头逐秒微调（Shift 为 0.1s）' },
      { keys: 'Alt + 点击画布', desc: '直接设定选中缩放段的聚焦中心点' },
    ],
  },
  {
    title: '时间轴剪辑',
    items: [
      { keys: 'V / C', desc: '切换选择工具 / 切割工具' },
      { keys: 'Ctrl + B', desc: '在播放头处分割主轨道片段' },
      { keys: 'Delete / Backspace', desc: '删除选中项（主轨道为波纹删剪）' },
      { keys: 'Ctrl + Z / Ctrl + Shift + Z', desc: '撤销 / 重做（含 AI 操作）' },
    ],
  },
  {
    title: '复制与属性复用',
    items: [
      { keys: 'Ctrl + C / Ctrl + V', desc: '复制 / 粘贴选中的时间轴片段或动效' },
      { keys: 'Ctrl + Shift + C', desc: '仅复制当前画布外观样式' },
      { keys: 'Ctrl + Shift + V', desc: '仅粘贴外观样式（不覆盖片段内容）' },
    ],
  },
  {
    title: '录制、标记与助手',
    items: [
      { keys: 'Ctrl + Alt + M', desc: '录制中全局打标记 / 编辑器内在播放头打标记' },
      { keys: 'Ctrl + K', desc: '快速切换到 AI 助手面板' },
      { keys: 'Ctrl + /', desc: '打开或关闭本快捷键速查表' },
    ],
  },
];

export const ShortcutModal: React.FC<ShortcutModalProps> = ({ onClose }) => {
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" style={{ width: 620 }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div className="modal-title">DogSC 快捷键速查表</div>
          <button className="icon-btn" onClick={onClose} title="关闭 (Esc)">
            <IconClose size={15} />
          </button>
        </div>

        <div className="shortcut-grid">
          {SHORTCUT_GROUPS.map((group) => (
            <div key={group.title} className="shortcut-group">
              <div className="section-label">{group.title}</div>
              <div className="shortcut-list">
                {group.items.map((item) => (
                  <div key={item.keys} className="shortcut-row">
                    <span className="shortcut-desc">{item.desc}</span>
                    <kbd className="shortcut-kbd">{item.keys}</kbd>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};

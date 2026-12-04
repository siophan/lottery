import React from 'react'
import ReactDOM from 'react-dom/client'
import { ConfigProvider, App as AntdApp, type ConfigProviderProps } from 'antd'
import zhCN from 'antd/locale/zh_CN'
import 'antd/dist/reset.css'
import './global.css'
import App from './App'

// 弹窗内容过长时在弹窗内部滚动，标题与按钮始终留在屏幕上。
// 少量内边距避免输入框的聚焦描边被滚动容器裁掉。
const MODAL = {
  styles: {
    body: {
      maxHeight: 'calc(100vh - 280px)',
      overflowY: 'auto',
      marginInline: -4,
      paddingInline: 4,
    },
  },
} satisfies ConfigProviderProps['modal']

// 表单校验失败时把第一个出错的字段滚到屏幕中间并聚焦。
const FORM = {
  scrollToFirstError: { block: 'center', focus: true },
} satisfies ConfigProviderProps['form']

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ConfigProvider
      locale={zhCN}
      modal={MODAL}
      form={FORM}
      theme={{ token: { colorPrimary: '#1677ff', borderRadius: 8 } }}
    >
      <AntdApp>
        <App />
      </AntdApp>
    </ConfigProvider>
  </React.StrictMode>,
)

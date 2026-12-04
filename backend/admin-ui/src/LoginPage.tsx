import { useState } from 'react'
import { LockOutlined, UserOutlined } from '@ant-design/icons'
import { Alert, App, Button, Form, Input, Typography, theme } from 'antd'
import { login } from './api'
import { BRAND, Logo, SUBTITLE } from './branding'

// 主色最浅的色调渐入灰色
const BACKGROUND = 'linear-gradient(135deg, #e6f4ff 0%, #f5f7fa 55%, #eef1ff 100%)'

interface LoginValues {
  username: string
  password: string
}

export default function LoginPage({ onSuccess }: { onSuccess: () => void }) {
  const { message } = App.useApp()
  const { token } = theme.useToken()
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string>()

  async function submit(values: LoginValues) {
    setSubmitting(true)
    setError(undefined)
    try {
      const r = await login(values.username, values.password)
      if (r.ok) {
        message.success('登录成功')
        onSuccess()
      } else {
        // 错误留在卡片里（含多次失败后的锁定提示），不会一闪而过
        setError(r.error || '用户名或密码错误')
      }
    } catch {
      setError('网络异常，请稍后重试')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div
      style={{
        minHeight: '100vh',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '64px 16px 24px',
        boxSizing: 'border-box',
        background: BACKGROUND,
      }}
    >
      <div
        style={{
          width: 400,
          maxWidth: '100%',
          boxSizing: 'border-box',
          padding: '40px 36px 32px',
          borderRadius: 12,
          background: token.colorBgContainer,
          boxShadow: '0 12px 40px rgba(22, 119, 255, 0.08), 0 2px 8px rgba(0, 0, 0, 0.04)',
        }}
      >
        <div style={{ textAlign: 'center', marginBottom: 32 }}>
          <div style={{ display: 'inline-block', marginBottom: 12 }}>
            <Logo size={56} />
          </div>
          <Typography.Title level={3} style={{ margin: 0 }}>
            {BRAND}
          </Typography.Title>
          <Typography.Text type="secondary">{SUBTITLE}</Typography.Text>
        </div>
        {error && <Alert type="error" showIcon message={error} style={{ marginBottom: 16 }} />}
        <Form<LoginValues> size="large" onFinish={submit} requiredMark={false}>
          <Form.Item name="username" rules={[{ required: true, whitespace: true, message: '请输入用户名' }]}>
            <Input
              aria-label="用户名"
              placeholder="用户名（代理请输入代理名称）"
              prefix={<UserOutlined />}
              autoComplete="username"
              autoFocus
            />
          </Form.Item>
          <Form.Item name="password" rules={[{ required: true, message: '请输入密码' }]}>
            <Input.Password
              aria-label="密码"
              placeholder="密码"
              prefix={<LockOutlined />}
              autoComplete="current-password"
            />
          </Form.Item>
          <Form.Item style={{ marginBottom: 0 }}>
            <Button type="primary" htmlType="submit" block loading={submitting}>
              登 录
            </Button>
          </Form.Item>
        </Form>
      </div>
      <Typography.Text type="secondary" style={{ marginTop: 24, fontSize: token.fontSizeSM }}>
        {BRAND} &copy; {new Date().getFullYear()}
      </Typography.Text>
    </div>
  )
}

const authService = require('../../services/auth-service');
const errorUtil = require('../../utils/error');

Component({
    properties: {
        visible: {
            type: Boolean,
            value: false,
            observer(visible) {
                if (visible) this.setData({ agreementAccepted: false, loginMessage: '', nickname: '' });
            },
        },
    },
    data: {
        agreementAccepted: false,
        loginLoading: false,
        loginMessage: '',
        nickname: '',
        nicknameStepVisible: false,
        nicknameSaving: false,
        pendingOnboarding: null,
    },
    methods: {
        preventTouchMove() {},
        dismiss() {
            if (this.data.loginLoading || this.data.nicknameStepVisible || this.data.nicknameSaving) return;
            this.setData({ agreementAccepted: false, loginMessage: '', nickname: '' });
            this.triggerEvent('dismiss');
        },
        changeAgreement(e) {
            const agreementAccepted = e.detail.value.includes('agree');
            this.setData({ agreementAccepted, nickname: agreementAccepted ? this.data.nickname : '' });
        },
        openAgreement(e) {
            wx.navigateTo({ url: `/pages/legal/index?type=${e.currentTarget.dataset.type}` });
        },
        requestAgreement() {
            this.setData({ loginMessage: '请阅读并自行勾选同意用户服务协议和隐私政策' });
        },
        handlePhoneNumber(e) {
            if (!this.data.agreementAccepted) return this.requestAgreement();
            if (this.data.loginLoading) return;
            const detail = e.detail || {};
            if (!detail.code) {
                this.setData({ loginMessage: '未完成手机号授权，你可以继续浏览或重新登录' });
                return;
            }
            this.setData({ loginLoading: true, loginMessage: '' });
            wx.login({
                success: async (result) => {
                    try {
                        if (!result.code) throw new Error('微信登录失败，请重试');
                        const loginResult = await authService.login({
                            loginCode: result.code,
                            phoneCode: detail.code,
                        });
                        if (loginResult.signUpFirst) {
                            this.setData({ loginLoading: false, nicknameStepVisible: true, pendingOnboarding: loginResult.onboarding });
                            return;
                        }
                        this.finishLogin(loginResult);
                    } catch (error) {
                        this.setData({ loginLoading: false, loginMessage: errorUtil.getMessage(error, '登录失败，请重试') });
                    }
                },
                fail: () => this.setData({ loginLoading: false, loginMessage: '微信登录失败，请重试' }),
            });
        },

        skipNickname() {
            this.setData({ nickname: '' });
            return this.submitNickname();
        },
        async submitNickname() {
            if (!this.data.nicknameStepVisible || this.data.nicknameSaving) return;
            this.setData({ nicknameSaving: true, loginMessage: '' });
            try {
                const user = await authService.updateNewAccountNickname(this.data.nickname);
                this.finishLogin({ user, onboarding: this.data.pendingOnboarding });
            } catch (error) {
                this.setData({ nicknameSaving: false, loginMessage: errorUtil.getMessage(error, '昵称保存失败，请重试') });
            }
        },
        finishLogin(loginResult) {
            this.setData({ loginLoading: false, nicknameSaving: false, agreementAccepted: false, nickname: '', nicknameStepVisible: false, pendingOnboarding: null });
            this.triggerEvent('success', { user: loginResult.user, onboarding: loginResult.onboarding });
        },
        handleNicknameInput(e) {
            this.setData({ nickname: String(e.detail.value || '').trim() });
        },
    },
});

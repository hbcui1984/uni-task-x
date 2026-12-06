<template>
	<view class="root">
		<checkbox-group @change="setAgree" class="checkbox-group">
			<checkbox style="transform: scale(0.7);" color="#42b983" />
			<text>同意</text>
		</checkbox-group>
		<view class="item" v-for="(agreement,index) in agreements" :key="index">
			<text class="agreement" @click="navigateTo(agreement)">{{agreement.title}}</text>
			<text class="hint" v-if="hasAnd(agreements,index)">和</text>
		</view>
	</view>
</template>

<script>
	export default {
		name:"uni-agreements",
		computed:{
			// 读取应用配置中的协议列表，未配置时返回空数组。
			agreements(){
				return getApp().globalData.config.about.agreements||[]
			}
		},
		methods:{
			// 在 WebView 中打开协议，url 为协议地址，title 为页面标题。
			navigateTo({url,title}){
				uni.navigateTo({
					url: '/pages/common/webview/webview?url='+url+'&title='+title,
					// 导航成功时保留默认行为，res 为导航接口的成功结果，当前无需消费。
					success: res => {},
					// 导航失败时保留接口默认行为，无额外处理。
					fail: () => {},
					// 导航流程结束后无需额外清理。
					complete: () => {}
				});
			},
			// 判断当前协议后是否需要显示“和”，agreements 为协议列表，index 为当前项下标。
			hasAnd(agreements,index){
				return agreements.length-1>index
			},
			// 切换同意状态并通知父组件，e 为复选框组的变更事件，状态由组件自身维护。
			setAgree(e){
				this.isAgree = !this.isAgree
				this.$emit('setAgree',this.isAgree)
			}
		},
		// 初始化本组件实例的协议勾选状态。
		data() {
			return {
				isAgree:false
			};
		}
	}
</script>

<style lang="scss" scoped>
/* #ifndef APP-NVUE */
view{
	display: flex;
	box-sizing: border-box;
	flex-direction: column;
}
/* #endif */
.root{
	flex-direction: row;
	align-items: center;
	font-size: 28rpx;
	color: #8a8f8b;
}
.checkbox-group{
	align-items: center;
	display: flex;
	flex-direction: row;
}
.item{
	flex-direction: row;
}
.agreement{
	color:#04498c;
}
</style>
